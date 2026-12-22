using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace Nightpane;

/// <summary>
/// Finds Wallpaper Engine wallpapers the user subscribed to on Steam and lists them where they are.
/// Nothing in the Steam folders is ever copied, changed or deleted.
/// </summary>
internal static class Steam
{
    private const string AppId = "431960"; // Wallpaper Engine
    public const string AssetsHost = "engine-assets.nightpane";
    public const string IdPrefix = "steam:";

    /// <summary>Virtual host name -> folder, for Web.Init.</summary>
    public static IReadOnlyDictionary<string, string> Hosts => _hosts ??= FindFolders();
    private static Dictionary<string, string>? _hosts;

    public const string WorkshopUrl = "https://steamcommunity.com/app/431960/workshop/";

    /// <summary>Opens a Workshop page in the Steam app, so subscribing downloads it, or in the browser without Steam.</summary>
    public static void OpenWorkshop(string? id)
    {
        string page = id != null && IsSteam(id) && ulong.TryParse(id[IdPrefix.Length..], out ulong n)
            ? $"https://steamcommunity.com/sharedfiles/filedetails/?id={n}" : WorkshopUrl;
        bool steam = Registry.ClassesRoot.OpenSubKey("steam") != null;
        Web.TryOpen(steam ? "steam://openurl/" + page : page);
    }

    private static readonly List<FileSystemWatcher> Watchers = new();
    private static System.Threading.Timer? _settle;

    /// <summary>Calls back (on a worker thread) a few seconds after Steam adds, updates or removes a wallpaper.</summary>
    public static void Watch(Action changed)
    {
        foreach (var (host, folder) in Hosts)
        {
            if (host == AssetsHost) continue;
            try
            {
                var w = new FileSystemWatcher(folder) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.DirectoryName | NotifyFilters.FileName };
                FileSystemEventHandler on = (_, e) =>
                {
                    // Downloads come in many pieces: wait until Steam has been quiet for a moment.
                    _settle?.Dispose();
                    _settle = new System.Threading.Timer(_ => changed(), null, 4000, Timeout.Infinite);
                };
                w.Created += on; w.Deleted += on; w.Renamed += (s, e) => on(s, e);
                w.EnableRaisingEvents = true;
                Watchers.Add(w);
            }
            catch { /* folder not readable: new ones show after "Look for new wallpapers" */ }
        }
    }

    public static bool IsSteam(string id) => id.StartsWith(IdPrefix, StringComparison.Ordinal);

    private static Dictionary<string, string> FindFolders()
    {
        var hosts = new Dictionary<string, string>();
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam");
            if (key?.GetValue("SteamPath") is not string root) return hosts;
            var libraries = new List<string> { Path.GetFullPath(root) };
            string list = Path.Combine(root, "steamapps", "libraryfolders.vdf");
            if (File.Exists(list))
                foreach (Match m in Regex.Matches(File.ReadAllText(list), "\"path\"\\s+\"([^\"]+)\""))
                    libraries.Add(Path.GetFullPath(m.Groups[1].Value.Replace(@"\\", @"\")));

            int n = 0;
            foreach (var lib in libraries.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                string shop = Path.Combine(lib, "steamapps", "workshop", "content", AppId);
                if (Directory.Exists(shop)) hosts[$"steam{n++}.nightpane"] = shop;
                string assets = Path.Combine(lib, "steamapps", "common", "wallpaper_engine", "assets");
                if (Directory.Exists(assets)) hosts[AssetsHost] = assets;
            }
        }
        catch { /* no Steam, or not readable: simply nothing to show */ }
        return hosts;
    }

    public static List<Wallpaper> Scan(string fit)
    {
        var result = new List<Wallpaper>();
        foreach (var (host, folder) in Hosts)
        {
            if (host == AssetsHost) continue;
            string[] dirs;
            try { dirs = Directory.GetDirectories(folder); } catch { continue; }
            foreach (var dir in dirs)
            {
                try { if (Read(host, dir, fit) is { } w) result.Add(w); } catch { /* skip a damaged item */ }
            }
        }
        return result.OrderBy(w => w.Name, StringComparer.CurrentCultureIgnoreCase).ToList();
    }

    private static Wallpaper? Read(string host, string dir, string fit)
    {
        string json = Path.Combine(dir, "project.json");
        if (!File.Exists(json)) return null;
        using var doc = JsonDocument.Parse(File.ReadAllText(json), new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
        var r = doc.RootElement;
        string Text(string k) => r.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        string item = Path.GetFileName(dir), file = Text("file"), title = Text("title").Trim();
        string type = Text("type").ToLowerInvariant();
        string root = $"https://{host}/{Uri.EscapeDataString(item)}/";
        JsonElement? props = r.TryGetProperty("general", out var g) && g.ValueKind == JsonValueKind.Object && g.TryGetProperty("properties", out var p) ? p.Clone() : null;

        string? thumb = null;
        foreach (var name in new[] { Text("preview"), "preview.jpg", "preview.gif", "preview.png" })
            if (name.Length > 0 && File.Exists(Path.Combine(dir, name))) { thumb = root + Escape(name); break; }

        string url;
        string? problem = null;
        bool heavy = false;
        switch (type)
        {
            case "video":
                if (!File.Exists(Path.Combine(dir, file))) return null;
                url = $"https://{Library.AppHost}/player.html?type=video&fit={fit}&src={Uri.EscapeDataString(root + Escape(file))}";
                break;
            case "scene":
                if (file.Length == 0) file = "scene.json";
                string package = Path.Combine(dir, Path.ChangeExtension(file, ".pkg"));
                if (!File.Exists(package)) package = Path.Combine(dir, "scene.pkg");
                if (!File.Exists(package)) return null;
                if (IsThreeD(package)) problem = "This one is a full 3D scene, which Nightpane can't play yet.";
                // Packages are compressed, so pictures inside unpack to many times this size on the graphics card.
                heavy = new FileInfo(package).Length > HeavyPackageBytes;
                url = $"https://{Library.AppHost}/scene.html?fit={fit}&src={Uri.EscapeDataString(root)}&assets={Uri.EscapeDataString($"https://{AssetsHost}/")}";
                break;
            case "web":
                if (!File.Exists(Path.Combine(dir, file))) return null;
                url = root + Escape(file);
                break;
            default:
                return null; // applications are programs, not wallpapers Nightpane can show
        }
        return new Wallpaper(IdPrefix + item, title.Length > 0 ? title : item, type, url, null, props) { Source = "steam", Thumb = thumb, Problem = problem, Heavy = heavy };
    }

    /// <summary>Scene packages above this size get a still picture in the library instead of a second live copy.</summary>
    private const long HeavyPackageBytes = 64L << 20;

    private static string Escape(string path) => string.Join('/', path.Replace('\\', '/').Split('/').Select(Uri.EscapeDataString));

    /// <summary>Reads just enough of a scene package to tell flat scenes from 3D ones.</summary>
    private static bool IsThreeD(string package)
    {
        try
        {
            using var f = new BinaryReader(File.OpenRead(package));
            string Str() { int n = f.ReadInt32(); if (n is < 0 or > 4096) throw new InvalidDataException(); return Encoding.UTF8.GetString(f.ReadBytes(n)); }
            Str();
            int count = f.ReadInt32();
            (int Offset, int Size)? scene = null;
            for (int i = 0; i < count; i++)
            {
                string name = Str().ToLowerInvariant();
                int offset = f.ReadInt32(), size = f.ReadInt32();
                if (name is "scene.json" or "gifscene.json") scene = (offset, size);
            }
            if (scene is not { } s || s.Size > 64 << 20) return false;
            f.BaseStream.Position += s.Offset;
            var bytes = f.ReadBytes(s.Size);
            var span = bytes.AsMemory(bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? 3 : 0);
            using var doc = JsonDocument.Parse(span, new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
            return doc.RootElement.TryGetProperty("general", out var g) &&
                   (!g.TryGetProperty("orthogonalprojection", out var o) || o.ValueKind == JsonValueKind.Null);
        }
        catch { return false; }
    }
}
