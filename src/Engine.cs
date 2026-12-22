using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace Nightpane;

/// <summary>The app: tray icon, wallpaper windows, pause rules, audio, mouse, playlist and settings.</summary>
internal sealed class Engine : ApplicationContext
{
    public static readonly Icon AppIcon = LoadIcon();
    public const string SpanKey = "span";

    public Settings Settings { get; } = Settings.Load();
    public List<Wallpaper> Wallpapers { get; private set; } = new();

    private readonly Dictionary<string, WallpaperWindow> _windows = new();
    private readonly NotifyIcon _tray;
    private readonly System.Windows.Forms.Timer _watch;
    private readonly ShellWatcher _shell;
    private readonly SynchronizationContext _ui;
    private readonly AudioCapture _audio = new();
    private readonly MouseForwarder _mouse = new();
    private readonly NowPlaying _playing = new();
    private Desktop.Host _host;
    private LibraryWindow? _library;
    private bool _exiting;
    private bool _syncing;
    private DateTime _lastRotate = DateTime.Now;
    private readonly Random _random = new();

    public Engine()
    {
        _ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        Wallpapers = Library.Scan(Settings.Fit);
        if (Settings.DefaultWallpaper == null || Wallpapers.All(w => w.Id != Settings.DefaultWallpaper))
            Settings.DefaultWallpaper = Wallpapers.FirstOrDefault()?.Id;

        _tray = new NotifyIcon { Icon = AppIcon, Text = "Nightpane", Visible = true, ContextMenuStrip = new ContextMenuStrip() };
        _tray.ContextMenuStrip.Opening += (_, _) => BuildMenu();
        _tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowLibrary(); };
        BuildMenu();

        _shell = new ShellWatcher(() => _ui.Post(_ => Reattach(), null));
        Steam.Watch(() => _ui.Post(_ => { if (!_exiting) Rescan(); }, null));
        SystemEvents.DisplaySettingsChanged += OnDisplaysChanged;
        SystemEvents.PowerModeChanged += OnPowerChanged;

        _audio.Spectrum += OnSpectrum;
        _playing.Changed += json => { foreach (var w in _windows.Values) w.SendMedia(json); };
        _mouse.Event += OnMouse;
        _mouse.Enabled = Settings.MouseInput;

        _watch = new System.Windows.Forms.Timer { Interval = 1000 };
        _watch.Tick += (_, _) => Watch();
        _watch.Start();

        _host = Desktop.Prepare();
        _ = SyncWindowsAsync();
    }

    // ---------- windows ----------

    private List<(string Key, Rectangle Area, bool Primary)> Layout()
    {
        if (Settings.Span && Screen.AllScreens.Length > 1)
            return new() { (SpanKey, SystemInformation.VirtualScreen, true) };
        return Screen.AllScreens.Select(s => (s.DeviceName, s.Bounds, s.Primary)).ToList();
    }

    private async Task SyncWindowsAsync()
    {
        if (_syncing) return;
        _syncing = true;
        try
        {
            var layout = Layout();
            foreach (var gone in _windows.Keys.Where(k => layout.All(l => l.Key != k)).ToList())
            {
                _windows[gone].Close();
                _windows[gone].Dispose();
                _windows.Remove(gone);
            }

            foreach (var (key, area, primary) in layout)
            {
                if (_windows.TryGetValue(key, out var existing))
                {
                    existing.Reposition(area, primary, _host);
                    continue;
                }
                var win = new WallpaperWindow(key, area, primary);
                win.AudioRequestChanged += UpdateAudio;
                win.MediaRequestChanged += w => { UpdateAudio(); if (w.WantsMedia && _playing.Json is { } now) w.SendMedia(now); };
                _windows[key] = win;
                win.Show();
                win.AttachTo(_host);
                var wp = Find(Settings.WallpaperFor(key));
                win.ShowWallpaper(wp, PropsFor(wp));
                win.SetFps(Settings.Fps);
                try
                {
                    await win.InitAsync();
                }
                catch (Exception ex)
                {
                    ShowWebView2Error(ex);
                    return;
                }
                win.SetAudio(Settings.Muted, Settings.Volume);
            }
            ApplyPauseState();
        }
        finally
        {
            _syncing = false;
        }
    }

    private static bool _warned;
    private static void ShowWebView2Error(Exception ex)
    {
        if (_warned) return;
        _warned = true;
        var r = MessageBox.Show(
            "Nightpane needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11.\n\n" +
            ex.Message + "\n\nOpen the download page?", "Nightpane", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
        if (r == DialogResult.Yes) Web.TryOpen("https://developer.microsoft.com/microsoft-edge/webview2/");
    }

    public Wallpaper? Find(string? id) => id == null ? null : Wallpapers.FirstOrDefault(w => w.Id == id);

    public Dictionary<string, object>? PropsFor(Wallpaper? wp) =>
        wp?.ValuesWith(Settings.Properties.GetValueOrDefault(wp.Id));

    private void Reattach()
    {
        if (_exiting) return;
        _host = Desktop.Prepare();
        foreach (var w in _windows.Values) w.AttachTo(_host);
    }

    private void OnDisplaysChanged(object? sender, EventArgs e) => _ui.Post(async _ =>
    {
        await Task.Delay(800); // let Explorer settle
        if (_exiting) return;
        _host = Desktop.Prepare();
        foreach (var w in _windows.Values) w.AttachTo(_host);
        await SyncWindowsAsync();
        _library?.PushState();
    }, null);

    private void OnPowerChanged(object? sender, PowerModeChangedEventArgs e) => _ui.Post(_ => ApplyPauseState(), null);

    private void RefreshWindows()
    {
        foreach (var w in _windows.Values)
        {
            var wp = Find(Settings.WallpaperFor(w.Key));
            w.ShowWallpaper(wp, PropsFor(wp));
            w.SetFps(Settings.Fps);
        }
        ApplyPauseState();
    }

    // ---------- commands used by the tray and the library ----------

    public void Apply(string? id, string? display)
    {
        if (id == null || Find(id) is not { Problem: null }) return;
        if (string.IsNullOrEmpty(display) || display == "all" || Settings.Span)
        {
            Settings.DefaultWallpaper = id;
            Settings.Displays.Clear();
        }
        else
        {
            Settings.Displays[display] = id;
        }
        _lastRotate = DateTime.Now;
        Settings.Save();
        RefreshWindows();
        _library?.PushState();
    }

    public void Rescan()
    {
        Wallpapers = Library.Scan(Settings.Fit);
        Settings.Playlist.RemoveAll(id => Wallpapers.All(w => w.Id != id));
        RefreshWindows();
        _library?.PushState();
    }

    public void Delete(string id)
    {
        if (Steam.IsSteam(id)) return;
        foreach (var w in _windows.Values.Where(w => w.WallpaperId == id)) w.ShowWallpaper(null, null);
        // Give the browser a moment to let go of the file.
        Task.Delay(400).ContinueWith(_ => _ui.Post(_ =>
        {
            try { Library.Delete(id); } catch (Exception ex) { MessageBox.Show(ex.Message, "Nightpane"); }
            Wallpapers = Library.Scan(Settings.Fit);
            if (Settings.DefaultWallpaper == id) Settings.DefaultWallpaper = Wallpapers.FirstOrDefault()?.Id;
            foreach (var key in Settings.Displays.Where(p => p.Value == id).Select(p => p.Key).ToList()) Settings.Displays.Remove(key);
            Settings.Playlist.Remove(id);
            Settings.Properties.Remove(id);
            Settings.Save();
            RefreshWindows();
            _library?.PushState();
        }, null));
    }

    public void SetProperty(string id, string key, JsonElement value)
    {
        if (!Settings.Properties.TryGetValue(id, out var map)) Settings.Properties[id] = map = new();
        map[key] = value.Clone();
        Settings.Save();
        PushProperties(id);
    }

    public void ResetProperties(string id)
    {
        Settings.Properties.Remove(id);
        Settings.Save();
        PushProperties(id);
    }

    private void PushProperties(string id)
    {
        var wp = Find(id);
        foreach (var w in _windows.Values.Where(w => w.WallpaperId == id)) w.SetProperties(PropsFor(wp));
    }

    public void SetInPlaylist(string id, bool on)
    {
        Settings.Playlist.Remove(id);
        if (on) Settings.Playlist.Add(id);
        Settings.Save();
    }

    public void SetOption(string key, JsonElement v)
    {
        switch (key)
        {
            case "muted": Settings.Muted = v.GetBoolean(); break;
            case "volume": Settings.Volume = Math.Clamp(v.GetInt32(), 0, 100); break;
            case "paused": Settings.Paused = v.GetBoolean(); break;
            case "pauseOnFullscreen": Settings.PauseOnFullscreen = v.GetBoolean(); break;
            case "pauseOnMaximized": Settings.PauseOnMaximized = v.GetBoolean(); break;
            case "pauseOnBattery": Settings.PauseOnBattery = v.GetBoolean(); break;
            case "startWithWindows": Startup.Enabled = v.GetBoolean(); break;
            case "mouseInput": Settings.MouseInput = _mouse.Enabled = v.GetBoolean(); break;
            case "audioInput": Settings.AudioInput = v.GetBoolean(); break;
            case "fps": Settings.Fps = Math.Clamp(v.GetInt32(), 0, 240); break;
            case "playlistEnabled": Settings.PlaylistEnabled = v.GetBoolean(); _lastRotate = DateTime.Now; break;
            case "playlistMinutes": Settings.PlaylistMinutes = Math.Clamp(v.GetInt32(), 1, 1440); break;
            case "playlistShuffle": Settings.PlaylistShuffle = v.GetBoolean(); break;
            case "span":
                Settings.Span = v.GetBoolean();
                Settings.Save();
                _ = SyncWindowsAsync().ContinueWith(_ => _ui.Post(_ => { RefreshWindows(); _library?.PushState(); }, null));
                return;
            case "fit":
                Settings.Fit = v.GetString() is "contain" or "fill" ? v.GetString()! : "cover";
                Settings.Save();
                Rescan();
                return;
        }
        Settings.Save();
        foreach (var w in _windows.Values)
        {
            w.SetAudio(Settings.Muted, Settings.Volume);
            w.SetFps(Settings.Fps);
        }
        ApplyPauseState();
    }

    public void NextInPlaylist()
    {
        var list = Settings.Playlist.Where(id => Find(id) != null).ToList();
        if (list.Count == 0) list = Wallpapers.Where(w => w.Problem == null).Select(w => w.Id).ToList();
        if (list.Count < 2) return;
        string? current = Settings.DefaultWallpaper;
        string next;
        if (Settings.PlaylistShuffle)
        {
            do { next = list[_random.Next(list.Count)]; } while (next == current);
        }
        else
        {
            int i = current == null ? -1 : list.IndexOf(current);
            next = list[(i + 1) % list.Count];
        }
        Apply(next, null);
    }

    // ---------- pausing ----------

    private void Watch()
    {
        if (_exiting) return;
        if (!Desktop.IsStillValid(_host)) Reattach(); // Explorer restarted
        if (Settings.PlaylistEnabled && DateTime.Now - _lastRotate >= TimeSpan.FromMinutes(Settings.PlaylistMinutes))
        {
            NextInPlaylist();
        }
        ApplyPauseState();
    }

    private void ApplyPauseState()
    {
        Screen? covered = null;
        if (Settings.PauseOnFullscreen || Settings.PauseOnMaximized)
        {
            var own = new HashSet<IntPtr>(_windows.Values.Select(w => w.Handle));
            if (_library != null && !_library.IsDisposed) own.Add(_library.Handle);
            covered = Desktop.CoveredScreen(Settings.PauseOnMaximized, own);
        }
        bool onBattery = Settings.PauseOnBattery && SystemInformation.PowerStatus.PowerLineStatus == PowerLineStatus.Offline;

        foreach (var w in _windows.Values)
        {
            bool hidden = covered != null && (w.Key == covered.DeviceName || (w.Key == SpanKey && covered.Bounds == w.Area));
            bool partlyCovered = covered != null && w.Key == SpanKey;
            w.SetPaused(Settings.Paused || onBattery || hidden || partlyCovered, hidden);
        }
        UpdateAudio();
    }

    // ---------- audio and mouse ----------

    private void UpdateAudio()
    {
        bool need = Settings.AudioInput && !_exiting && _windows.Values.Any(w => w.WantsAudio && w.IsActive);
        if (need && !_audio.Running) _audio.Start();
        else if (!need && _audio.Running) _audio.Stop();
        _playing.Running = !_exiting && _windows.Values.Any(w => w.WantsMedia && w.IsActive);
    }

    private void OnSpectrum(float[] data)
    {
        // Build the JSON once on the audio thread, then hand it to the UI thread.
        var sb = new StringBuilder("{\"type\":\"audio\",\"data\":[", 1200);
        for (int i = 0; i < data.Length; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(data[i].ToString("0.###", CultureInfo.InvariantCulture));
        }
        sb.Append("]}");
        string json = sb.ToString();
        _ui.Post(_ =>
        {
            foreach (var w in _windows.Values) w.SendAudio(json);
        }, null);
    }

    private void OnMouse(MouseForwarder.MouseEvent ev)
    {
        foreach (var w in _windows.Values)
        {
            if (w.Area.Contains(ev.Screen)) { w.SendMouse(ev); break; }
        }
    }

    // ---------- tray ----------

    private void BuildMenu()
    {
        var menu = _tray.ContextMenuStrip!;
        menu.Items.Clear();
        var open = new ToolStripMenuItem("Open Nightpane", null, (_, _) => ShowLibrary()) { Font = new Font(menu.Font, FontStyle.Bold) };
        menu.Items.Add(open);
        menu.Items.Add(new ToolStripSeparator());

        foreach (var w in Wallpapers.Where(w => w.Problem == null && (Settings.Playlist.Count == 0 || Settings.Playlist.Contains(w.Id))).Take(20))
        {
            var item = new ToolStripMenuItem(w.Name, null, (_, _) => Apply(w.Id, null))
            {
                Checked = Settings.DefaultWallpaper == w.Id && (Settings.Displays.Count == 0 || Settings.Span),
            };
            menu.Items.Add(item);
        }
        if (Wallpapers.Count > 20) menu.Items.Add(new ToolStripMenuItem("More in Nightpane…", null, (_, _) => ShowLibrary()));
        menu.Items.Add(new ToolStripSeparator());

        menu.Items.Add(new ToolStripMenuItem("Next wallpaper", null, (_, _) => NextInPlaylist()));
        menu.Items.Add(new ToolStripMenuItem("Pause", null, (_, _) => Toggle("paused", !Settings.Paused)) { Checked = Settings.Paused });
        menu.Items.Add(new ToolStripMenuItem("Mute", null, (_, _) => Toggle("muted", !Settings.Muted)) { Checked = Settings.Muted });
        menu.Items.Add(new ToolStripMenuItem("Reload wallpapers", null, (_, _) => { foreach (var w in _windows.Values) w.Reload(); }));
        menu.Items.Add(new ToolStripMenuItem("Open wallpapers folder", null, (_, _) => Web.TryOpen(Library.WallpapersDir)));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Exit", null, (_, _) => Shutdown()));
    }

    private void Toggle(string key, bool value)
    {
        SetOption(key, JsonDocument.Parse(value ? "true" : "false").RootElement);
        _library?.PushState();
    }

    public void ShowLibrary()
    {
        if (_library == null || _library.IsDisposed)
        {
            _library = new LibraryWindow(this);
            _library.FormClosed += (_, _) => _library = null;
            _library.Show();
        }
        else
        {
            if (_library.WindowState == FormWindowState.Minimized) _library.WindowState = FormWindowState.Normal;
            _library.Activate();
        }
    }

    public IEnumerable<(string Key, string Name, Rectangle Area, bool Primary)> Displays()
    {
        var screens = Screen.AllScreens;
        for (int i = 0; i < screens.Length; i++)
            yield return (screens[i].DeviceName, $"Display {i + 1}{(screens[i].Primary ? " (main)" : "")}", screens[i].Bounds, screens[i].Primary);
    }

    private void Shutdown()
    {
        _exiting = true;
        _watch.Stop();
        SystemEvents.DisplaySettingsChanged -= OnDisplaysChanged;
        SystemEvents.PowerModeChanged -= OnPowerChanged;
        _mouse.Dispose();
        _audio.Dispose();
        _playing.Dispose();
        _library?.Close();
        foreach (var w in _windows.Values) { w.Close(); w.Dispose(); }
        _windows.Clear();
        _tray.Visible = false;
        _tray.Dispose();
        _shell.DestroyHandle();
        Desktop.RefreshStaticWallpaper();
        ExitThread();
    }

    private static Icon LoadIcon()
    {
        using var s = typeof(Engine).Assembly.GetManifestResourceStream("Nightpane.ico");
        return s != null ? new Icon(s) : SystemIcons.Application;
    }

    /// <summary>Hidden window that hears "TaskbarCreated", which Explorer broadcasts after it restarts.</summary>
    private sealed class ShellWatcher : NativeWindow
    {
        private readonly Action _onRestart;
        private readonly int _msg = RegisterWindowMessage("TaskbarCreated");

        public ShellWatcher(Action onRestart)
        {
            _onRestart = onRestart;
            CreateHandle(new CreateParams { Caption = "NightpaneShellWatcher" });
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == _msg) _onRestart();
            base.WndProc(ref m);
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int RegisterWindowMessage(string name);
    }
}
