using System.Text.Json;
using Windows.Media.Control;

namespace Nightpane;

/// <summary>Song title and progress from Windows' own media controls. It stays on this PC and only runs when a wallpaper shows it.</summary>
internal sealed class NowPlaying : IDisposable
{
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 1000 };
    private GlobalSystemMediaTransportControlsSessionManager? _manager;
    private bool _busy;

    public string? Json { get; private set; }
    public event Action<string>? Changed;

    public NowPlaying() => _timer.Tick += async (_, _) => await Poll();

    public bool Running
    {
        get => _timer.Enabled;
        set { if (value == _timer.Enabled) return; _timer.Enabled = value; if (value) _ = Poll(); }
    }

    private async Task Poll()
    {
        if (_busy) return;
        _busy = true;
        try
        {
            _manager ??= await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
            var session = _manager.GetCurrentSession();
            object msg = new { type = "media", state = 0, title = "", artist = "", album = "", position = 0.0, duration = 0.0 };
            if (session != null)
            {
                var m = await session.TryGetMediaPropertiesAsync();
                var t = session.GetTimelineProperties();
                var status = session.GetPlaybackInfo().PlaybackStatus;
                bool playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                var position = t.Position;
                if (playing && t.LastUpdatedTime.Year > 2000) position += DateTimeOffset.Now - t.LastUpdatedTime;
                if (position > t.EndTime) position = t.EndTime;
                msg = new
                {
                    type = "media",
                    state = playing ? 1 : status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused ? 2 : 0,
                    title = m?.Title ?? "",
                    artist = m?.Artist ?? "",
                    album = m?.AlbumTitle ?? "",
                    position = Math.Round(position.TotalSeconds, 1),
                    duration = Math.Round(t.EndTime.TotalSeconds, 1),
                };
            }
            string json = JsonSerializer.Serialize(msg);
            if (json == Json) return;
            Json = json;
            Changed?.Invoke(json);
        }
        catch { _manager = null; }
        finally { _busy = false; }
    }

    public void Dispose() => _timer.Dispose();
}
