using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Nightpane;

internal static class Web
{
    private static Task<CoreWebView2Environment>? _env;

    public static Task<CoreWebView2Environment> Environment => _env ??= Create();

    private static Task<CoreWebView2Environment> Create()
    {
        var opts = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required --disable-features=HardwareMediaKeyHandling");
        string data = Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData), "Nightpane", "WebView2");
        return CoreWebView2Environment.CreateAsync(null, data, opts);
    }

    /// <summary>Creates the browser and maps app:// and wallpaper:// folders to local virtual hosts.</summary>
    public static async Task Init(WebView2 view)
    {
        await view.EnsureCoreWebView2Async(await Environment);
        var core = view.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping(Library.AppHost, Library.AppDir, CoreWebView2HostResourceAccessKind.Allow);
        core.SetVirtualHostNameToFolderMapping(Library.WallHost, Library.WallpapersDir, CoreWebView2HostResourceAccessKind.Allow);
        foreach (var (host, folder) in Steam.Hosts) core.SetVirtualHostNameToFolderMapping(host, folder, CoreWebView2HostResourceAccessKind.Allow);
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
#if !DEBUG
        core.Settings.AreDevToolsEnabled = false;
#endif
        // Links open in the normal browser, never inside a wallpaper.
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            TryOpen(e.Uri);
        };
    }

    public static void TryOpen(string target)
    {
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target) { UseShellExecute = true }); }
        catch { }
    }
}
