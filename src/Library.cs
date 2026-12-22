using System.Text.Json;

namespace Nightpane;

internal sealed record Wallpaper(string Id, string Name, string Kind, string Url, string? Description, JsonElement? Properties = null)
{
    /// <summary>"steam", "builtin" or "mine".</summary>
    public string Source { get; init; } = "mine";
    /// <summary>Address of a still preview, when there is one.</summary>
    public string? Thumb { get; init; }
    /// <summary>Why this wallpaper can't be shown, or null when it can.</summary>
    public string? Problem { get; init; }
    /// <summary>Big enough that a second live copy in the library would cost gigabytes of graphics memory.</summary>
    public bool Heavy { get; init; }

    /// <summary>Default values merged with the user's choices, in the {key: {value}} shape wallpapers receive.</summary>
    public Dictionary<string, object> ValuesWith(Dictionary<string, JsonElement>? user)
    {
        var result = new Dictionary<string, object>();
        if (Properties is not { ValueKind: JsonValueKind.Object } defs) return result;
        foreach (var p in defs.EnumerateObject())
        {
            object? v = null;
            if (user != null && user.TryGetValue(p.Name, out var u)) v = u;
            else if (p.Value.TryGetProperty("value", out var d)) v = d;
            if (v != null) result[p.Name] = new { value = v };
        }
        return result;
    }
}

/// <summary>Scans the wallpapers folder. A wallpaper is either a folder with index.html, or a video/image file.</summary>
internal static class Library
{
    public const string AppHost = "app.nightpane";
    public const string WallHost = "wallpapers.nightpane";

    public static readonly string[] VideoExt = { ".mp4", ".webm", ".mov", ".m4v", ".mkv" };
    public static readonly string[] ImageExt = { ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif" };

    private static readonly HashSet<string> BuiltIn = new(StringComparer.OrdinalIgnoreCase) { "aurora", "clock", "constellations", "pulse", "tides" };

    public static string BaseDir => AppContext.BaseDirectory;
    public static string AppDir => Path.Combine(BaseDir, "app");
    public static string WallpapersDir => Path.Combine(BaseDir, "wallpapers");

    public static List<Wallpaper> Scan(string fit)
    {
        Directory.CreateDirectory(WallpapersDir);
        var list = new List<Wallpaper>();

        foreach (var dir in Directory.GetDirectories(WallpapersDir).OrderBy(d => d, StringComparer.OrdinalIgnoreCase))
        {
            var wp = ReadFolder(dir, fit);
            if (wp != null) list.Add(wp);
        }

        foreach (var file in Directory.GetFiles(WallpapersDir).OrderBy(f => f, StringComparer.OrdinalIgnoreCase))
        {
            string ext = Path.GetExtension(file).ToLowerInvariant();
            string? kind = VideoExt.Contains(ext) ? "video" : ImageExt.Contains(ext) ? "image" : null;
            if (kind == null) continue;
            string id = Path.GetFileName(file);
            string src = $"https://{WallHost}/{Uri.EscapeDataString(id)}";
            string url = $"https://{AppHost}/player.html?type={kind}&fit={fit}&src={Uri.EscapeDataString(src)}";
            list.Add(new Wallpaper(id, Pretty(Path.GetFileNameWithoutExtension(file)), kind, url, null) { Thumb = kind == "image" ? src : null });
        }
        list.AddRange(Steam.Scan(fit));
        return list;
    }

    /// <summary>
    /// A web wallpaper folder. Metadata comes from wallpaper.json (Nightpane's own format) or, for web wallpapers
    /// you made for Wallpaper Engine, from its project.json ("title", "file", "general.properties").
    /// </summary>
    private static Wallpaper? ReadFolder(string dir, string fit)
    {
        string id = Path.GetFileName(dir);
        string name = Pretty(id);
        string entry = "index.html";
        string? desc = null;
        JsonElement? props = null;
        string? picture = null, mask = null;

        var project = Path.Combine(dir, "project.json");
        if (File.Exists(project))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(project), new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
                var r = doc.RootElement;
                if (r.TryGetProperty("type", out var t) && !string.Equals(t.GetString(), "web", StringComparison.OrdinalIgnoreCase)) return null;
                if (r.TryGetProperty("title", out var n) && n.GetString() is { Length: > 0 } title) name = title;
                if (r.TryGetProperty("description", out var d)) desc = d.GetString();
                if (r.TryGetProperty("file", out var f) && f.GetString() is { Length: > 0 } file) entry = file;
                if (r.TryGetProperty("general", out var g) && g.TryGetProperty("properties", out var p)) props = p.Clone();
            }
            catch { }
        }

        var meta = Path.Combine(dir, "wallpaper.json");
        if (File.Exists(meta))
        {
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(meta), new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
                var r = doc.RootElement;
                if (r.TryGetProperty("name", out var n)) name = n.GetString() ?? name;
                if (r.TryGetProperty("description", out var d)) desc = d.GetString();
                if (r.TryGetProperty("file", out var f) && f.GetString() is { Length: > 0 } file) entry = file;
                if (r.TryGetProperty("properties", out var p)) props = p.Clone();
                if (r.TryGetProperty("picture", out var pic)) picture = pic.GetString(); // made in the studio
                if (r.TryGetProperty("mask", out var mk)) mask = mk.GetString();
            }
            catch { }
        }

        string root = $"https://{WallHost}/{Uri.EscapeDataString(id)}/";
        string? thumb = new[] { "preview.jpg", "preview.png", "preview.gif" }.Where(f => File.Exists(Path.Combine(dir, f))).Select(f => root + f).FirstOrDefault();
        if (picture != null)
        {
            if (!File.Exists(Path.Combine(dir, picture))) return null;
            string q = $"https://{AppHost}/effects.html?fit={fit}&src={Uri.EscapeDataString(root + Uri.EscapeDataString(picture))}";
            if (mask != null && File.Exists(Path.Combine(dir, mask))) q += $"&mask={Uri.EscapeDataString(root + Uri.EscapeDataString(mask))}";
            return new Wallpaper(id, name, "effects", q, desc, props) { Thumb = thumb };
        }
        if (!File.Exists(Path.Combine(dir, entry))) return null;
        string path = string.Join('/', entry.Replace('\\', '/').Split('/').Select(Uri.EscapeDataString));
        return new Wallpaper(id, name, "web", $"https://{WallHost}/{Uri.EscapeDataString(id)}/{path}", desc, props) { Thumb = thumb, Source = BuiltIn.Contains(id) ? "builtin" : "mine" };
    }

    private static string Pretty(string s)
    {
        s = s.Replace('-', ' ').Replace('_', ' ').Trim();
        return s.Length == 0 ? s : char.ToUpperInvariant(s[0]) + s[1..];
    }

    /// <summary>Copies a file or folder into the library and returns its new id.</summary>
    public static string Import(string path)
    {
        Directory.CreateDirectory(WallpapersDir);
        if (Directory.Exists(path))
        {
            string name = Unique(Path.GetFileName(path.TrimEnd('\\', '/')));
            CopyDir(path, Path.Combine(WallpapersDir, name));
            return name;
        }
        if (Path.GetExtension(path).Equals(".html", StringComparison.OrdinalIgnoreCase) || Path.GetFileName(path).Equals("project.json", StringComparison.OrdinalIgnoreCase))
        {
            string id = Import(Path.GetDirectoryName(path)!);
            string copied = Path.Combine(WallpapersDir, id);
            string file = Path.GetFileName(path);
            bool hasEntry = File.Exists(Path.Combine(copied, "index.html")) || File.Exists(Path.Combine(copied, "project.json")) || File.Exists(Path.Combine(copied, "wallpaper.json"));
            if (!hasEntry && file.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
                File.WriteAllText(Path.Combine(copied, "wallpaper.json"), JsonSerializer.Serialize(new { file }));
            return id;
        }
        string fileName = Unique(Path.GetFileName(path));
        File.Copy(path, Path.Combine(WallpapersDir, fileName));
        return fileName;
    }

    /// <summary>Saves a picture with effects from the studio as a new wallpaper and returns its id.</summary>
    public static string SaveEffects(string name, string pictureFile, JsonElement properties, byte[]? maskPng, byte[]? previewJpg)
    {
        string ext = Path.GetExtension(pictureFile).ToLowerInvariant();
        if (!ImageExt.Contains(ext)) throw new InvalidOperationException("Choose a picture, such as a JPG or PNG.");
        Directory.CreateDirectory(WallpapersDir);
        string safe = string.Concat(name.Select(c => Path.GetInvalidFileNameChars().Contains(c) ? ' ' : c)).Trim().TrimEnd('.');
        if (safe.Length == 0) safe = "My wallpaper";
        if (safe.Length > 60) safe = safe[..60].Trim();
        string id = Unique(safe), dir = Path.Combine(WallpapersDir, id);
        Directory.CreateDirectory(dir);
        File.Copy(pictureFile, Path.Combine(dir, "picture" + ext));
        if (maskPng != null) File.WriteAllBytes(Path.Combine(dir, "mask.png"), maskPng);
        if (previewJpg != null) File.WriteAllBytes(Path.Combine(dir, "preview.jpg"), previewJpg);
        File.WriteAllText(Path.Combine(dir, "wallpaper.json"), JsonSerializer.Serialize(
            new { name, picture = "picture" + ext, mask = maskPng != null ? "mask.png" : null, properties }, new JsonSerializerOptions { WriteIndented = true }));
        return id;
    }

    private static string Unique(string name)
    {
        string candidate = name;
        int i = 2;
        while (File.Exists(Path.Combine(WallpapersDir, candidate)) || Directory.Exists(Path.Combine(WallpapersDir, candidate)))
        {
            candidate = Path.GetFileNameWithoutExtension(name) + $" ({i++})" + Path.GetExtension(name);
        }
        return candidate;
    }

    private static void CopyDir(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)));
        foreach (var d in Directory.GetDirectories(from)) CopyDir(d, Path.Combine(to, Path.GetFileName(d)));
    }

    public static void Delete(string id)
    {
        if (Steam.IsSteam(id) || id.Length == 0) return;
        string path = Path.Combine(WallpapersDir, id);
        if (!Path.GetFullPath(path).StartsWith(Path.GetFullPath(WallpapersDir), StringComparison.OrdinalIgnoreCase)) return;
        if (Directory.Exists(path))
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory(path, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
        else if (File.Exists(path))
            Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(path, Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
    }
}
