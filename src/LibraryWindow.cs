using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Nightpane;

/// <summary>The gallery window: live previews of every wallpaper, per-display picking and settings.</summary>
internal sealed class LibraryWindow : Form
{
    private readonly WebView2 _web;
    private readonly Engine _engine;
    private bool _ready;

    public LibraryWindow(Engine engine)
    {
        _engine = engine;
        Text = "Nightpane";
        Icon = Engine.AppIcon;
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 600);
        Size = new Size(1280, 860);
        BackColor = Color.FromArgb(43, 13, 24);
        _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(43, 13, 24) };
        Controls.Add(_web);
        Load += async (_, _) => await InitAsync();
    }

    private async Task InitAsync()
    {
        await Web.Init(_web);
        _web.CoreWebView2.WebMessageReceived += OnMessage;
        _web.CoreWebView2.IsMuted = true; // previews are silent
        _ready = true;
        _web.CoreWebView2.Navigate($"https://{Library.AppHost}/library.html");
    }

    public void PushState()
    {
        if (!_ready) return;
        var s = _engine.Settings;
        var state = new
        {
            type = "state",
            wallpapers = _engine.Wallpapers.Select(w => new
            {
                id = w.Id,
                name = w.Name,
                kind = w.Kind,
                url = w.Url,
                description = w.Description,
                properties = w.Properties,
                values = s.Properties.GetValueOrDefault(w.Id),
                inPlaylist = s.Playlist.Contains(w.Id),
                source = w.Source,
                thumb = w.Thumb,
                problem = w.Problem,
                heavy = w.Heavy,
            }),
            displays = _engine.Displays().Select(d => new
            {
                id = d.Key,
                name = d.Name,
                width = d.Area.Width,
                height = d.Area.Height,
                wallpaper = s.WallpaperFor(d.Key),
            }),
            settings = new
            {
                defaultWallpaper = s.DefaultWallpaper,
                muted = s.Muted,
                volume = s.Volume,
                paused = s.Paused,
                pauseOnFullscreen = s.PauseOnFullscreen,
                pauseOnMaximized = s.PauseOnMaximized,
                pauseOnBattery = s.PauseOnBattery,
                fit = s.Fit,
                fps = s.Fps,
                span = s.Span,
                mouseInput = s.MouseInput,
                audioInput = s.AudioInput,
                playlistEnabled = s.PlaylistEnabled,
                playlistMinutes = s.PlaylistMinutes,
                playlistShuffle = s.PlaylistShuffle,
                startWithWindows = Startup.Enabled,
            },
        };
        _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(state));
    }

    private void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonElement m;
        try { m = JsonDocument.Parse(e.WebMessageAsJson).RootElement; } catch { return; }
        string cmd = m.TryGetProperty("cmd", out var c) ? c.GetString() ?? "" : "";
        string? Str(string k) => m.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

        switch (cmd)
        {
            case "ready":
                break;
            case "apply":
                _engine.Apply(Str("id"), Str("display"));
                break;
            case "import":
                ImportFiles();
                break;
            case "importFolder":
                ImportFolder();
                break;
            case "delete":
                var id = Str("id");
                if (id != null && MessageBox.Show(this, $"Move \"{id}\" to the Recycle Bin?", "Nightpane", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) == DialogResult.OK)
                {
                    _engine.Delete(id);
                }
                break;
            case "studioSave":
                SaveStudio(m, e);
                break;
            case "workshop":
                Steam.OpenWorkshop(Str("id"));
                break;
            case "openFolder":
                Web.TryOpen(Library.WallpapersDir);
                break;
            case "refresh":
                _engine.Rescan();
                break;
            case "setProperty":
                if (Str("id") is { } pid && Str("key") is { } pkey && m.TryGetProperty("value", out var pval))
                    _engine.SetProperty(pid, pkey, pval);
                return; // the page already shows the new value; skip a full refresh while dragging sliders
            case "resetProperties":
                if (Str("id") is { } rid) _engine.ResetProperties(rid);
                break;
            case "playlist":
                if (Str("id") is { } lid && m.TryGetProperty("on", out var lon)) _engine.SetInPlaylist(lid, lon.GetBoolean());
                break;
            case "next":
                _engine.NextInPlaylist();
                break;
            case "set":
                if (m.TryGetProperty("key", out var k) && m.TryGetProperty("value", out var val))
                    _engine.SetOption(k.GetString() ?? "", val);
                if (k.GetString() == "volume") return;
                break;
        }
        PushState();
    }

    /// <summary>The studio sends its settings as JSON and the chosen picture as a file handle.</summary>
    private void SaveStudio(JsonElement m, CoreWebView2WebMessageReceivedEventArgs e)
    {
        static byte[]? Data(JsonElement m, string key)
        {
            if (!m.TryGetProperty(key, out var v) || v.GetString() is not { } s) return null;
            int comma = s.IndexOf(',');
            return comma < 0 ? null : Convert.FromBase64String(s[(comma + 1)..]);
        }
        try
        {
            string? file = e.AdditionalObjects?.OfType<CoreWebView2File>().FirstOrDefault()?.Path;
            if (string.IsNullOrEmpty(file) && m.TryGetProperty("from", out var from) && _engine.Find(from.GetString()) is { Kind: "image" } picture)
                file = Path.Combine(Library.WallpapersDir, picture.Id);
            if (string.IsNullOrEmpty(file)) throw new InvalidOperationException("The picture could not be opened. Choose it again.");
            string id = Library.SaveEffects(m.GetProperty("name").GetString() ?? "", file, m.GetProperty("properties"), Data(m, "mask"), Data(m, "preview"));
            _engine.Rescan();
            _engine.Apply(id, null);
            _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "saved", id }));
        }
        catch (Exception ex)
        {
            _web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "saveFailed", message = ex.Message }));
        }
    }

    private void ImportFiles()
    {
        using var dlg = new OpenFileDialog
        {
            Title = "Add wallpapers",
            Multiselect = true,
            Filter = "Wallpapers|*.mp4;*.webm;*.mov;*.m4v;*.mkv;*.jpg;*.jpeg;*.png;*.gif;*.webp;*.bmp;*.avif;index.html|All files|*.*",
        };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        string? last = null;
        foreach (var f in dlg.FileNames)
        {
            try { last = Library.Import(f); }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, "Couldn't add " + Path.GetFileName(f)); }
        }
        _engine.Rescan();
        if (last != null) _engine.Apply(last, null);
    }

    private void ImportFolder()
    {
        using var dlg = new FolderBrowserDialog { Description = "Pick a folder that contains index.html" };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        if (!File.Exists(Path.Combine(dlg.SelectedPath, "index.html")))
        {
            MessageBox.Show(this, "That folder has no index.html, so it isn't a web wallpaper.", "Nightpane");
            return;
        }
        string id = Library.Import(dlg.SelectedPath);
        _engine.Rescan();
        _engine.Apply(id, null);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _web.Dispose();
        base.Dispose(disposing);
    }
}
