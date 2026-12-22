using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Nightpane;

/// <summary>One borderless window per display (or one spanning all), living behind the desktop icons.</summary>
internal sealed class WallpaperWindow : Form
{
    private readonly WebView2 _web;
    private string? _url;
    private bool _paused;
    private bool _hidden;
    private bool _ready;
    private int _volume = 50;
    private int _fps = 60;
    private object? _properties;

    public string Key { get; }
    public Rectangle Area { get; private set; }
    public bool Primary { get; private set; }
    public string? WallpaperId { get; private set; }

    /// <summary>The page asked for audio data (nightpane.on('audio') or wallpaperRegisterAudioListener).</summary>
    public bool WantsAudio { get; private set; }

    /// <summary>The page shows what is playing (nightpane.on('media')).</summary>
    public bool WantsMedia { get; private set; }

    public event Action? AudioRequestChanged;
    public event Action<WallpaperWindow>? MediaRequestChanged;

    public WallpaperWindow(string key, Rectangle area, bool primary)
    {
        Key = key;
        Area = area;
        Primary = primary;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.Black;
        Text = "Nightpane wallpaper";
        Location = new Point(-32000, -32000);
        Size = area.Size;

        _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
        Controls.Add(_web);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x00000080 /*WS_EX_TOOLWINDOW*/ | 0x08000000 /*WS_EX_NOACTIVATE*/;
            return cp;
        }
    }

    protected override bool ShowWithoutActivation => true;

    public async Task InitAsync()
    {
        await Web.Init(_web);
        var core = _web.CoreWebView2;
        string runtime = File.ReadAllText(Path.Combine(Library.AppDir, "runtime.js"));
        await core.AddScriptToExecuteOnDocumentCreatedAsync(runtime);
        core.NavigationStarting += (_, _) => { SetWantsAudio(false); WantsMedia = false; MediaRequestChanged?.Invoke(this); };
        core.NavigationCompleted += (_, _) => SendState();
        core.WebMessageReceived += OnMessage;
        _ready = true;
        if (_url != null) core.Navigate(_url);
    }

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var m = doc.RootElement;
            if (m.TryGetProperty("cmd", out var c) && c.GetString() == "audio")
                SetWantsAudio(m.TryGetProperty("on", out var on) && on.GetBoolean());
            else if (c.GetString() == "media") { WantsMedia = true; MediaRequestChanged?.Invoke(this); }
        }
        catch { }
    }

    private void SetWantsAudio(bool on)
    {
        if (on == WantsAudio) return;
        WantsAudio = on;
        AudioRequestChanged?.Invoke();
    }

    public void AttachTo(Desktop.Host host) => Desktop.Attach(Handle, Area, host);

    public void Reposition(Rectangle area, bool primary, Desktop.Host host)
    {
        bool sizeChanged = area.Size != Area.Size;
        Area = area;
        Primary = primary;
        Desktop.Reposition(Handle, area, host);
        if (sizeChanged) SendState();
    }

    public void ShowWallpaper(Wallpaper? wp, object? properties)
    {
        _properties = properties;
        string url = wp?.Url ?? $"https://{Library.AppHost}/empty.html";
        if (wp?.Id == WallpaperId && url == _url) { SendProperties(); return; }
        WallpaperId = wp?.Id;
        _url = url;
        if (_ready) _web.CoreWebView2.Navigate(_url);
    }

    public void Reload()
    {
        if (_ready && _url != null) _web.CoreWebView2.Navigate(_url);
    }

    public void SetProperties(object? properties)
    {
        _properties = properties;
        SendProperties();
    }

    public void SetAudio(bool muted, int volume)
    {
        _volume = volume;
        if (!_ready) return;
        _web.CoreWebView2.IsMuted = muted;
        Post(new { type = "volume", value = volume / 100.0 });
    }

    public void SetFps(int fps)
    {
        if (fps == _fps) return;
        _fps = fps;
        Post(new { type = "fps", value = fps });
    }

    /// <summary>Paused freezes animation and media. Hidden also stops rendering (used when a fullscreen app covers it).</summary>
    public void SetPaused(bool paused, bool hidden)
    {
        if (paused != _paused)
        {
            _paused = paused;
            Post(new { type = paused ? "pause" : "resume" });
        }
        if (hidden != _hidden)
        {
            _hidden = hidden;
            if (_ready) _web.Visible = !hidden;
        }
    }

    public bool IsActive => !_paused && !_hidden;

    public void SendMouse(MouseForwarder.MouseEvent ev)
    {
        if (!IsActive) return;
        Post(new
        {
            type = "mouse",
            kind = ev.Kind.ToString().ToLowerInvariant(),
            x = ev.Screen.X - Area.X,
            y = ev.Screen.Y - Area.Y,
            w = Area.Width,
            h = Area.Height,
            button = ev.Button,
            delta = ev.Delta,
        });
    }

    public void SendAudio(string json)
    {
        if (!_ready || !WantsAudio || !IsActive) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(json); } catch { }
    }

    public void SendMedia(string json)
    {
        if (!_ready || !WantsMedia) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(json); } catch { }
    }

    private void SendState()
    {
        Post(new { type = _paused ? "pause" : "resume" });
        Post(new { type = "volume", value = _volume / 100.0 });
        Post(new { type = "fps", value = _fps });
        Post(new { type = "screen", width = Area.Width, height = Area.Height, primary = Primary });
        SendProperties();
    }

    private void SendProperties()
    {
        if (_properties != null) Post(new { type = "properties", values = _properties });
    }

    private void Post(object msg)
    {
        if (!_ready) return;
        try { _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(msg)); } catch { }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _web.Dispose();
        base.Dispose(disposing);
    }
}
