using System.Runtime.InteropServices;
using System.Text;

namespace Nightpane;

/// <summary>
/// Wallpapers sit behind the icons, so they never get mouse input by themselves.
/// This watches the mouse system-wide (low-level hook, read-only) and, when the cursor is over
/// the bare desktop, reports moves and clicks so the engine can pass them to the wallpaper.
/// </summary>
internal sealed class MouseForwarder : IDisposable
{
    public enum Kind { Move, Down, Up, Wheel }
    public readonly record struct MouseEvent(Kind Kind, Point Screen, int Button, int Delta);

    public event Action<MouseEvent>? Event;

    private IntPtr _hook;
    private readonly HookProc _proc;
    private long _lastMove;
    private Point _lastPos;

    public MouseForwarder()
    {
        _proc = Callback;
    }

    public bool Enabled
    {
        get => _hook != IntPtr.Zero;
        set
        {
            if (value && _hook == IntPtr.Zero)
                _hook = SetWindowsHookEx(WH_MOUSE_LL, _proc, GetModuleHandle(null), 0);
            else if (!value && _hook != IntPtr.Zero)
            {
                UnhookWindowsHookEx(_hook);
                _hook = IntPtr.Zero;
            }
        }
    }

    private IntPtr Callback(int code, IntPtr wParam, IntPtr lParam)
    {
        if (code >= 0)
        {
            try { Handle((int)wParam, Marshal.PtrToStructure<MSLLHOOKSTRUCT>(lParam)); }
            catch { /* never let an error break the system-wide mouse */ }
        }
        return CallNextHookEx(_hook, code, wParam, lParam);
    }

    private void Handle(int msg, MSLLHOOKSTRUCT info)
    {
        var pt = new Point(info.pt.X, info.pt.Y);
        Kind kind;
        int button = 0, delta = 0;
        switch (msg)
        {
            case WM_MOUSEMOVE:
                long now = Environment.TickCount64;
                if (now - _lastMove < 12 || pt == _lastPos) return; // ~80 Hz is plenty
                _lastMove = now; _lastPos = pt;
                kind = Kind.Move; break;
            case WM_LBUTTONDOWN: kind = Kind.Down; button = 0; break;
            case WM_LBUTTONUP: kind = Kind.Up; button = 0; break;
            case WM_RBUTTONDOWN: kind = Kind.Down; button = 2; break;
            case WM_RBUTTONUP: kind = Kind.Up; button = 2; break;
            case WM_MBUTTONDOWN: kind = Kind.Down; button = 1; break;
            case WM_MBUTTONUP: kind = Kind.Up; button = 1; break;
            case WM_MOUSEWHEEL: kind = Kind.Wheel; delta = (short)((info.mouseData >> 16) & 0xffff); break;
            default: return;
        }
        if (!IsDesktopAt(pt)) return;
        Event?.Invoke(new MouseEvent(kind, pt, button, delta));
    }

    private static bool IsDesktopAt(Point pt)
    {
        IntPtr h = WindowFromPoint(new POINT { X = pt.X, Y = pt.Y });
        if (h == IntPtr.Zero) return false;
        var sb = new StringBuilder(64);
        GetClassName(h, sb, sb.Capacity);
        string c = sb.ToString();
        if (c is "SysListView32" or "SHELLDLL_DefView" or "WorkerW" or "Progman") return true;
        // Our own wallpaper windows (WinForms + WebView2 child windows).
        return c.StartsWith("WindowsForms", StringComparison.Ordinal) || c.StartsWith("Chrome_", StringComparison.Ordinal)
            ? IsOurs(h) : false;
    }

    private static bool IsOurs(IntPtr h)
    {
        GetWindowThreadProcessId(h, out uint pid);
        if (pid != Environment.ProcessId) return false;
        // Ours and somewhere under the desktop (not the library window).
        for (IntPtr p = GetParent(h); p != IntPtr.Zero; p = GetParent(p))
        {
            if (GetClassNameOf(p) is "Progman" or "WorkerW") return true;
        }
        return false;
    }

    private static string GetClassNameOf(IntPtr h)
    {
        if (h == IntPtr.Zero) return "";
        var sb = new StringBuilder(64);
        GetClassName(h, sb, sb.Capacity);
        return sb.ToString();
    }

    public void Dispose() => Enabled = false;

    // ---- Win32 ----
    private const int WH_MOUSE_LL = 14;
    private const int WM_MOUSEMOVE = 0x0200, WM_LBUTTONDOWN = 0x0201, WM_LBUTTONUP = 0x0202,
        WM_RBUTTONDOWN = 0x0204, WM_RBUTTONUP = 0x0205, WM_MBUTTONDOWN = 0x0207, WM_MBUTTONUP = 0x0208, WM_MOUSEWHEEL = 0x020A;

    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }

    private delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string? name);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT pt);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr h);
}
