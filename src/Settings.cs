using System.Text.Json;

namespace Nightpane;

internal sealed class Settings
{
    /// <summary>Wallpaper id shown on every display without its own choice.</summary>
    public string? DefaultWallpaper { get; set; } = "aurora";

    /// <summary>Per-display choices, keyed by Screen.DeviceName.</summary>
    public Dictionary<string, string> Displays { get; set; } = new();

    public bool Muted { get; set; } = true;
    public int Volume { get; set; } = 50;
    public bool Paused { get; set; }
    public bool PauseOnFullscreen { get; set; } = true;
    public bool PauseOnMaximized { get; set; }
    public string Fit { get; set; } = "cover";
    public bool PauseOnBattery { get; set; } = true;
    /// <summary>Frame-rate cap for web wallpapers; 0 means no cap.</summary>
    public int Fps { get; set; } = 60;
    /// <summary>Show one wallpaper stretched across every display.</summary>
    public bool Span { get; set; }
    public bool MouseInput { get; set; } = true;
    public bool AudioInput { get; set; } = true;

    public bool PlaylistEnabled { get; set; }
    public int PlaylistMinutes { get; set; } = 15;
    public bool PlaylistShuffle { get; set; }
    public List<string> Playlist { get; set; } = new();

    /// <summary>User-chosen property values per wallpaper: id -> key -> value.</summary>
    public Dictionary<string, Dictionary<string, JsonElement>> Properties { get; set; } = new();

    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true };

    public static string Dir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nightpane");

    /// <summary>The app was called Backdrop before: bring its settings along once.</summary>
    public static void MoveFromOldName()
    {
        try
        {
            string old = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Backdrop", "settings.json");
            string now = Path.Combine(Dir, "settings.json");
            if (File.Exists(now) || !File.Exists(old)) return;
            Directory.CreateDirectory(Dir);
            File.Copy(old, now);
        }
        catch { /* start with defaults */ }
    }
    private static string FilePath => Path.Combine(Dir, "settings.json");

    public static Settings Load()
    {
        MoveFromOldName();
        try
        {
            if (File.Exists(FilePath))
                return JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new Settings();
        }
        catch { /* fall back to defaults */ }
        return new Settings();
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Dir);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(this, Json));
        }
        catch { /* not fatal */ }
    }

    public string? WallpaperFor(string displayKey) =>
        !Span && Displays.TryGetValue(displayKey, out var id) ? id : DefaultWallpaper;
}

internal static class Startup
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "Nightpane";

    public static bool Enabled
    {
        get
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(Name) is string s && Environment.ProcessPath is { } me && s.Contains(me, StringComparison.OrdinalIgnoreCase);
        }
        set
        {
            using var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) key.SetValue(Name, $"\"{Environment.ProcessPath}\" --background");
            else key.DeleteValue(Name, false);
        }
    }
}
