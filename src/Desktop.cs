using System.Runtime.InteropServices;
using System.Text;

namespace Nightpane;

/// <summary>
/// Places windows behind the desktop icons.
/// Handles both the classic layout (a WorkerW sibling behind the icon view, Windows 10 to 11 23H2)
/// and the "raised desktop" layout of Windows 11 24H2+, where the icon view and WorkerW are children of Progman.
/// </summary>
internal static class Desktop
{
    /// <param name="Parent">Window our wallpaper becomes a child of.</param>
    /// <param name="InsertAfter">Raised desktop only: the icon view, which our window must sit directly under.</param>
    /// <param name="Worker">Raised desktop only: Explorer's own wallpaper WorkerW, which must stay below ours.</param>
    internal readonly record struct Host(IntPtr Parent, IntPtr InsertAfter, IntPtr Worker, bool Raised);

    public static Host Prepare()
    {
        IntPtr progman = FindWindow("Progman", null);

        // Ask Explorer to create the WorkerW that sits between the wallpaper and the icons.
        SendMessageTimeout(progman, 0x052C, new IntPtr(0xD), new IntPtr(0x1), SMTO_NORMAL, 1000, out _);
        SendMessageTimeout(progman, 0x052C, IntPtr.Zero, IntPtr.Zero, SMTO_NORMAL, 1000, out _);

        // Windows 11 24H2+ ("raised desktop"): Progman has WS_EX_NOREDIRECTIONBITMAP, and both the icon view
        // (SHELLDLL_DefView) and the wallpaper WorkerW are its children. Microsoft's guidance is to add our own
        // WS_EX_LAYERED child under the icon view and above the WorkerW.
        IntPtr defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
        bool noRedirect = (GetWindowLongPtr(progman, GWL_EXSTYLE).ToInt64() & WS_EX_NOREDIRECTIONBITMAP) != 0;
        if (defView != IntPtr.Zero && (noRedirect || FindWindowEx(progman, IntPtr.Zero, "WorkerW", null) != IntPtr.Zero))
        {
            IntPtr wallWorker = FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
            return new Host(progman, defView, wallWorker, true);
        }

        // Classic: find the top-level window that holds the icons, then the WorkerW right after it.
        IntPtr worker = IntPtr.Zero;
        EnumWindows((top, _) =>
        {
            IntPtr view = FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null);
            if (view != IntPtr.Zero)
            {
                worker = FindWindowEx(IntPtr.Zero, top, "WorkerW", null);
            }
            return true;
        }, IntPtr.Zero);

        if (worker == IntPtr.Zero) worker = progman;
        return new Host(worker, IntPtr.Zero, IntPtr.Zero, false);
    }

    /// <summary>Re-parents <paramref name="hwnd"/> behind the icons and sizes it to a screen rectangle.</summary>
    public static void Attach(IntPtr hwnd, Rectangle screenBounds, Host host)
    {
        // Become a plain child window (styles must be set before SetParent for the layered case to stick).
        long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
        style = (style & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU)) | WS_CHILD;
        SetWindowLongPtr(hwnd, GWL_STYLE, new IntPtr(style));

        long ex = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
        ex |= WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        if (host.Raised) ex |= WS_EX_LAYERED;
        SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(ex));
        if (host.Raised) SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);

        SetParent(hwnd, host.Parent);
        Reposition(hwnd, screenBounds, host);
    }

    public static void Reposition(IntPtr hwnd, Rectangle screenBounds, Host host)
    {
        var r = new RECT { Left = screenBounds.Left, Top = screenBounds.Top, Right = screenBounds.Right, Bottom = screenBounds.Bottom };
        MapWindowPoints(IntPtr.Zero, host.Parent, ref r, 2);
        uint flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        IntPtr after = host.Raised ? host.InsertAfter : HWND_BOTTOM;
        SetWindowPos(hwnd, after, r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, flags);

        // Keep Explorer's wallpaper WorkerW at the very bottom so it can't cover us.
        if (host.Raised && host.Worker != IntPtr.Zero && GetWindow(host.Parent, GW_CHILD) is var first && first != IntPtr.Zero
            && GetWindow(first, GW_HWNDLAST) != host.Worker)
        {
            SetWindowPos(host.Worker, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }

    public static bool IsStillValid(Host host) =>
        IsWindow(host.Parent) && (!host.Raised || host.Worker == IntPtr.Zero || IsWindow(host.Worker));

    /// <summary>Forces Explorer to repaint the static wallpaper (used on exit).</summary>
    public static void RefreshStaticWallpaper()
    {
        var sb = new StringBuilder(520);
        if (SystemParametersInfo(SPI_GETDESKWALLPAPER, (uint)sb.Capacity, sb, 0))
        {
            SystemParametersInfo(SPI_SETDESKWALLPAPER, 0, sb, SPIF_SENDCHANGE);
        }
    }

    /// <summary>Returns the screen that a foreground app is covering (fullscreen, or maximized when allowed), else null.</summary>
    public static Screen? CoveredScreen(bool includeMaximized, ICollection<IntPtr> ownWindows)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero || ownWindows.Contains(fg)) return null;

        var cls = new StringBuilder(64);
        GetClassName(fg, cls, cls.Capacity);
        string c = cls.ToString();
        if (c is "Progman" or "WorkerW" or "Shell_TrayWnd" or "Shell_SecondaryTrayWnd") return null;
        if (!IsWindowVisible(fg) || IsIconic(fg)) return null;

        // Ignore cloaked windows (e.g. suspended UWP apps)
        if (DwmGetWindowAttribute(fg, DWMWA_CLOAKED, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return null;

        if (!GetWindowRect(fg, out RECT wr)) return null;
        var rect = Rectangle.FromLTRB(wr.Left, wr.Top, wr.Right, wr.Bottom);
        var screen = Screen.FromRectangle(rect);
        if (rect.Contains(screen.Bounds)) return screen;
        if (includeMaximized && IsZoomed(fg)) return screen;
        return null;
    }

    // ---- Win32 ----
    private const uint SMTO_NORMAL = 0x0000;
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOOLWINDOW = 0x00000080;
    private const long WS_EX_NOACTIVATE = 0x08000000;
    private const long WS_EX_LAYERED = 0x00080000;
    private const long WS_EX_NOREDIRECTIONBITMAP = 0x00200000;
    private const int GWL_STYLE = -16;
    private const long WS_CHILD = 0x40000000;
    private const long WS_POPUP = 0x80000000;
    private const long WS_CAPTION = 0x00C00000;
    private const long WS_THICKFRAME = 0x00040000;
    private const long WS_SYSMENU = 0x00080000;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint GW_HWNDLAST = 1;
    private const uint GW_CHILD = 5;
    private const uint LWA_ALPHA = 0x2;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_SHOWWINDOW = 0x0040;
    private static readonly IntPtr HWND_BOTTOM = new(1);
    private const uint SPI_GETDESKWALLPAPER = 0x0073;
    private const uint SPI_SETDESKWALLPAPER = 0x0014;
    private const uint SPIF_SENDCHANGE = 0x02;
    private const int DWMWA_CLOAKED = 14;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string? cls, string? name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string? cls, string? name);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern int MapWindowPoints(IntPtr from, IntPtr to, ref RECT pts, uint count);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll")] private static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SystemParametersInfo(uint action, uint param, StringBuilder value, uint winIni);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
}
