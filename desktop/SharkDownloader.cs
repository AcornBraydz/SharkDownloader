using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("Shark Downloader")]
[assembly: AssemblyProduct("Shark Downloader")]

internal static class Program
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string id);

    [STAThread]
    private static void Main()
    {
        bool started;
        using (var instance = new Mutex(true, @"Local\SharkDownloader.Desktop", out started))
        {
            if (!started)
            {
                MessageBox.Show("Shark Downloader ya está abierto.", "Shark Downloader");
                return;
            }

            SetCurrentProcessExplicitAppUserModelID("SharkDownloader.Desktop");
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window = new SharkWindow(AppDomain.CurrentDomain.BaseDirectory))
                Application.Run(window);
        }
    }
}

internal sealed class SharkWindow : Form
{
    private const int CaptionColorAttribute = 35;
    private const int TextColorAttribute = 36;
    private static readonly Guid DownloadsFolder = new Guid("374DE290-123F-4565-9164-39C4925E467B");

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath(ref Guid folder, uint flags, IntPtr token, out IntPtr path);

    private readonly string root;
    private readonly Label status;
    private readonly CancellationTokenSource shutdown = new CancellationTokenSource();
    private WebView2 view;
    private Process preparation;
    private Process server;
    private Process browser;
    private Uri home;
    private Task saving;
    private bool closing;
    private bool canClose;

    internal SharkWindow(string root)
    {
        this.root = root;
        Text = "Shark Downloader";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1100, 740);
        MinimumSize = new Size(360, 420);
        BackColor = Color.FromArgb(9, 19, 30);
        status = new Label {
            Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
            ForeColor = Color.FromArgb(237, 246, 252), Font = new Font("Segoe UI", 13),
            Text = "Iniciando Shark Downloader…", Padding = new Padding(20)
        };
        Controls.Add(status);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (SystemInformation.HighContrast) return;
        var caption = ColorTranslator.ToWin32(Color.FromArgb(16, 31, 45));
        var text = ColorTranslator.ToWin32(Color.FromArgb(237, 246, 252));
        DwmSetWindowAttribute(Handle, CaptionColorAttribute, ref caption, sizeof(int));
        DwmSetWindowAttribute(Handle, TextColorAttribute, ref text, sizeof(int));
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            await Prepare();
            if (closing) return;
            home = await StartServer();
            if (closing) return;

            var sdk = Path.Combine(root, "desktop", "runtime");
            CoreWebView2Environment.SetLoaderDllFolderPath(sdk);
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "SharkDownloader", "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (closing) return;

            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
            Controls.Add(view);
            view.BringToFront();
            await view.EnsureCoreWebView2Async(environment);
            if (closing) return;

            browser = Process.GetProcessById((int)view.CoreWebView2.BrowserProcessId);
            view.CoreWebView2.NavigationStarting += (sender, args) => { args.Cancel = !IsLocal(args.Uri); };
            view.CoreWebView2.NewWindowRequested += (sender, args) => { args.Handled = true; };
            view.CoreWebView2.DownloadStarting += (sender, args) => { args.Cancel = true; };
            view.CoreWebView2.WebMessageReceived += SaveDownload;
            view.Source = home;
        }
        catch (Exception error)
        {
            if (closing) return;
            MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private async Task Prepare()
    {
        if (File.Exists(Path.Combine(root, "frontend", "dist", "index.html")) &&
            File.Exists(Path.Combine(root, "backend", "node_modules", "express", "package.json")) &&
            File.Exists(Path.Combine(root, "backend", "node_modules", "ffmpeg-static", "ffmpeg.exe")) &&
            File.Exists(Path.Combine(root, "backend", "node_modules", "yt-dlp-exec", "bin", "yt-dlp.exe"))) return;

        status.Text = "Preparando Shark Downloader…";
        using (var node = Process.Start(new ProcessStartInfo {
            FileName = Path.Combine(Environment.SystemDirectory, "where.exe"),
            Arguments = "node.exe", WorkingDirectory = root,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
        }))
        {
            await Task.Run(() => node.WaitForExit());
            if (closing) return;
            if (node.ExitCode != 0)
                throw new InvalidOperationException("Instala Node.js LTS desde nodejs.org y vuelve a abrir Shark Downloader.");
        }
        preparation = Process.Start(new ProcessStartInfo {
            FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe"),
            Arguments = @"/d /c scripts\preparar.bat < nul", WorkingDirectory = root,
            UseShellExecute = false, CreateNoWindow = true
        });
        var child = preparation;
        await Task.Run(() => child.WaitForExit());
        if (!closing && child.ExitCode != 0)
            throw new InvalidOperationException("No se pudo preparar Shark Downloader. Comprueba tu conexión y ejecuta scripts\\preparar.bat para ver el detalle.");
    }

    private async Task<Uri> StartServer()
    {
        const string readyPrefix = "SHARK_DESKTOP_READY ";
        var settings = new ProcessStartInfo {
            FileName = "node.exe", Arguments = "server.js", WorkingDirectory = Path.Combine(root, "backend"),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        settings.EnvironmentVariables["NODE_ENV"] = "production";
        settings.EnvironmentVariables["HOST"] = "127.0.0.1";
        settings.EnvironmentVariables["OPEN_BROWSER"] = "0";
        settings.EnvironmentVariables["ENABLE_TUNNEL"] = "0";
        settings.EnvironmentVariables["SHARK_DESKTOP_APP"] = "1";

        var ready = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        server = new Process { StartInfo = settings, EnableRaisingEvents = true };
        server.OutputDataReceived += (sender, args) => {
            int port;
            if (args.Data != null && args.Data.StartsWith(readyPrefix, StringComparison.Ordinal) &&
                int.TryParse(args.Data.Substring(readyPrefix.Length), out port) && port > 0 && port <= 65535)
                ready.TrySetResult(port);
        };
        server.ErrorDataReceived += (sender, args) => { };
        server.Exited += (sender, args) => ready.TrySetException(new InvalidOperationException(
            "El servidor no pudo iniciar. Cierra cualquier otra sesión de Shark Downloader y vuelve a abrir la aplicación."));
        try { server.Start(); }
        catch (System.ComponentModel.Win32Exception)
        {
            server.Dispose();
            server = null;
            throw new InvalidOperationException("Instala Node.js LTS desde nodejs.org y vuelve a abrir Shark Downloader.");
        }
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
        if (await Task.WhenAny(ready.Task, Task.Delay(12000)) != ready.Task)
            throw new TimeoutException("El servidor de Shark Downloader tardó demasiado en iniciar.");
        return new Uri("http://localhost:" + await ready.Task + "/");
    }

    private bool IsLocal(string address)
    {
        Uri uri;
        return Uri.TryCreate(address, UriKind.Absolute, out uri) && home != null &&
            uri.Scheme == home.Scheme && uri.Host == home.Host && uri.Port == home.Port;
    }

    private async void SaveDownload(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (closing || !IsLocal(e.Source) || saving != null) return;
        var message = e.WebMessageAsJson.Trim('"');
        Guid jobId;
        if (!Guid.TryParseExact(message, "D", out jobId)) return;

        var result = "saved:";
        try
        {
            saving = SaveToDownloads(jobId, shutdown.Token);
            await saving;
        }
        catch (Exception error)
        {
            Trace.TraceError("No se pudo guardar la descarga {0}: {1}", jobId, error);
            result = "save-error:";
        }
        finally
        {
            saving = null;
        }
        if (!closing) view.CoreWebView2.PostWebMessageAsString(result + jobId);
    }

    private static string GetDownloadsPath()
    {
        var folder = DownloadsFolder;
        var path = IntPtr.Zero;
        try
        {
            Marshal.ThrowExceptionForHR(SHGetKnownFolderPath(ref folder, 0, IntPtr.Zero, out path));
            return Marshal.PtrToStringUni(path);
        }
        finally
        {
            Marshal.FreeCoTaskMem(path);
        }
    }

    private async Task SaveToDownloads(Guid jobId, CancellationToken token)
    {
        var directory = GetDownloadsPath();
        Directory.CreateDirectory(directory);
        var stagedPath = Path.Combine(directory, ".shark-" + Guid.NewGuid().ToString("N") + ".part");
        try
        {
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })
            using (var client = new HttpClient(handler))
            using (var request = new HttpRequestMessage(HttpMethod.Get, new Uri(home, "api/jobs/" + jobId + "/file")))
            {
                var password = Environment.GetEnvironmentVariable("ACCESS_PASSWORD");
                if (!String.IsNullOrEmpty(password))
                    request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue(
                        "Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes("desktop:" + password)));
                await SaveResponse(client, request, stagedPath, directory, token);
            }
        }
        finally
        {
            File.Delete(stagedPath);
        }
    }

    private static async Task SaveResponse(HttpClient client, HttpRequestMessage request, string stagedPath,
        string directory, CancellationToken token)
    {
        using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token))
        {
            response.EnsureSuccessStatusCode();
            var disposition = response.Content.Headers.ContentDisposition;
            if (disposition == null || disposition.DispositionType != "attachment")
                throw new IOException("El servidor no devolvió un archivo.");
            var filename = Path.GetFileName(disposition.FileNameStar ?? (disposition.FileName ?? "").Trim('"'));
            if (String.IsNullOrWhiteSpace(filename)) throw new IOException("El archivo no tiene nombre.");

            using (token.Register(response.Dispose))
            using (var input = await response.Content.ReadAsStreamAsync())
            using (var output = new FileStream(stagedPath, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, 81920, true))
            {
                await input.CopyToAsync(output, 81920, token);
                var expected = response.Content.Headers.ContentLength;
                if (expected.HasValue && output.Length != expected.Value)
                    throw new IOException("La descarga llegó incompleta.");
            }

            token.ThrowIfCancellationRequested();
            MoveToAvailableName(stagedPath, directory, filename);
        }
    }

    private static void MoveToAvailableName(string stagedPath, string directory, string filename)
    {
        var destination = Path.Combine(directory, filename);
        var name = Path.GetFileNameWithoutExtension(filename);
        var extension = Path.GetExtension(filename);
        for (var suffix = 2; ; suffix++)
        {
            try { File.Move(stagedPath, destination); return; }
            catch (IOException)
            {
                if (!File.Exists(destination) && !Directory.Exists(destination)) throw;
                destination = Path.Combine(directory, name + " (" + suffix + ")" + extension);
            }
        }
    }

    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (canClose) return;
        e.Cancel = true;
        if (closing) return;
        closing = true;
        Hide();
        try
        {
            shutdown.Cancel();
            if (server != null && !server.HasExited)
            {
                try { server.StandardInput.Close(); }
                catch (IOException) { /* El servidor acaba de salir. */ }
            }
            try { if (view != null) view.Dispose(); }
            catch (COMException) { /* El navegador ya se desconectó. */ }
            if (saving != null)
            {
                try { await saving; }
                catch (Exception) { /* SaveDownload handles the result. */ }
            }
            await Task.WhenAll(
                Task.Run(() => StopOwnedProcess(preparation, 0)),
                Task.Run(() => StopOwnedProcess(server, 6500)),
                Task.Run(() => StopOwnedProcess(browser, 3500)));
        }
        finally
        {
            shutdown.Dispose();
            canClose = true;
            Close();
        }
    }

    private static void StopOwnedProcess(Process process, int graceMs)
    {
        if (process == null || process.WaitForExit(graceMs)) return;
        using (var killer = Process.Start(new ProcessStartInfo {
            FileName = Path.Combine(Environment.SystemDirectory, "taskkill.exe"),
            Arguments = "/PID " + process.Id + " /T /F", UseShellExecute = false, CreateNoWindow = true
        }))
        {
            killer.WaitForExit(3000);
        }
        process.WaitForExit(1200);
    }
}
