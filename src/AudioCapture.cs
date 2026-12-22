using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace Nightpane;

/// <summary>
/// Listens to whatever the PC is playing (WASAPI loopback) and turns it into a 128-value spectrum:
/// 64 bands for the left channel then 64 for the right, low to high frequency, roughly 0..1.
/// </summary>
internal sealed class AudioCapture : IDisposable
{
    public const int Bands = 64;
    private const int N = 2048; // FFT size

    public event Action<float[]>? Spectrum;

    private readonly object _lock = new();
    private readonly float[] _left = new float[N];
    private readonly float[] _right = new float[N];
    private int _write;
    private int _sampleRate = 48000;
    private readonly float[] _smooth = new float[Bands * 2];
    private readonly float[] _peak = { 0.05f, 0.05f };
    private WasapiLoopbackCapture? _capture;
    private System.Threading.Timer? _timer;
    private long _lastData;
    private bool _disposed;

    public bool Running => _timer != null;

    public void Start()
    {
        if (_timer != null) return;
        StartCapture();
        _timer = new System.Threading.Timer(_ => Tick(), null, 0, 33);
    }

    public void Stop()
    {
        _timer?.Dispose();
        _timer = null;
        StopCapture();
        Array.Clear(_smooth);
    }

    private void StartCapture()
    {
        try
        {
            _capture = new WasapiLoopbackCapture();
            _sampleRate = _capture.WaveFormat.SampleRate;
            _capture.DataAvailable += OnData;
            _capture.RecordingStopped += (_, _) =>
            {
                // Output device changed or went away: try again shortly.
                if (_disposed || _timer == null) return;
                Task.Delay(1500).ContinueWith(_ => { if (_timer != null && !_disposed) { StopCapture(); StartCapture(); } });
            };
            _capture.StartRecording();
        }
        catch
        {
            _capture = null; // no output device; the spectrum just stays at zero
        }
    }

    private void StopCapture()
    {
        var c = _capture;
        _capture = null;
        if (c == null) return;
        try { c.StopRecording(); } catch { }
        try { c.Dispose(); } catch { }
    }

    private void OnData(object? sender, WaveInEventArgs e)
    {
        var fmt = (sender as WasapiLoopbackCapture)?.WaveFormat;
        if (fmt == null || e.BytesRecorded == 0) return;
        int ch = fmt.Channels;
        int bytes = fmt.BitsPerSample / 8;
        int frames = e.BytesRecorded / (bytes * ch);
        // Loopback capture is almost always 32-bit float (plain or "extensible" format).
        bool isFloat = fmt.Encoding == WaveFormatEncoding.IeeeFloat ||
                       (fmt.Encoding == WaveFormatEncoding.Extensible && fmt.BitsPerSample == 32);

        float Read(int frame, int c)
        {
            int o = (frame * ch + c) * bytes;
            if (isFloat && bytes == 4) return BitConverter.ToSingle(e.Buffer, o);
            if (bytes == 2) return BitConverter.ToInt16(e.Buffer, o) / 32768f;
            if (bytes == 4) return BitConverter.ToInt32(e.Buffer, o) / 2147483648f;
            return 0;
        }

        lock (_lock)
        {
            for (int i = 0; i < frames; i++)
            {
                float l = Read(i, 0);
                float r = ch > 1 ? Read(i, 1) : l;
                _left[_write] = l;
                _right[_write] = r;
                _write = (_write + 1) % N;
            }
        }
        _lastData = Environment.TickCount64;
    }

    private void Tick()
    {
        var output = new float[Bands * 2];
        bool silent = Environment.TickCount64 - _lastData > 250;
        if (!silent)
        {
            var re = new float[N];
            var im = new float[N];
            for (int c = 0; c < 2; c++)
            {
                lock (_lock)
                {
                    var src = c == 0 ? _left : _right;
                    for (int i = 0; i < N; i++)
                    {
                        float w = 0.5f * (1 - MathF.Cos(2 * MathF.PI * i / (N - 1))); // Hann window
                        re[i] = src[(_write + i) % N] * w;
                        im[i] = 0;
                    }
                }
                Fft(re, im);
                Bin(re, im, output, c);
            }
        }

        for (int i = 0; i < output.Length; i++)
        {
            // fast attack, slow release
            float v = output[i];
            _smooth[i] = v > _smooth[i] ? v * 0.7f + _smooth[i] * 0.3f : _smooth[i] * 0.82f + v * 0.18f;
            output[i] = _smooth[i] < 0.001f ? 0 : _smooth[i];
        }
        Spectrum?.Invoke(output);
    }

    private void Bin(float[] re, float[] im, float[] output, int channel)
    {
        const float fMin = 30f, fMax = 16000f;
        float hzPerBin = (float)_sampleRate / N;
        float peak = 0;
        var bands = new float[Bands];
        for (int b = 0; b < Bands; b++)
        {
            float f0 = fMin * MathF.Pow(fMax / fMin, (float)b / Bands);
            float f1 = fMin * MathF.Pow(fMax / fMin, (float)(b + 1) / Bands);
            int i0 = Math.Max(1, (int)(f0 / hzPerBin));
            int i1 = Math.Max(i0 + 1, (int)(f1 / hzPerBin));
            float sum = 0;
            for (int i = i0; i < i1 && i < N / 2; i++) sum = MathF.Max(sum, MathF.Sqrt(re[i] * re[i] + im[i] * im[i]));
            // Gentle tilt so highs aren't always tiny compared to bass.
            float v = sum * (1f + b / (float)Bands * 2.5f);
            bands[b] = v;
            peak = MathF.Max(peak, v);
        }
        // Auto-gain: follow the loudest recent band so quiet and loud music both fill the range.
        _peak[channel] = MathF.Max(peak, _peak[channel] * 0.995f);
        float norm = MathF.Max(_peak[channel], 2f);
        for (int b = 0; b < Bands; b++)
            output[channel * Bands + b] = MathF.Min(1.2f, MathF.Pow(bands[b] / norm, 0.8f));
    }

    private static void Fft(float[] re, float[] im)
    {
        int n = re.Length;
        for (int i = 1, j = 0; i < n; i++)
        {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { (re[i], re[j]) = (re[j], re[i]); (im[i], im[j]) = (im[j], im[i]); }
        }
        for (int len = 2; len <= n; len <<= 1)
        {
            float ang = -2 * MathF.PI / len;
            float wr = MathF.Cos(ang), wi = MathF.Sin(ang);
            for (int i = 0; i < n; i += len)
            {
                float cr = 1, ci = 0;
                for (int k = 0; k < len / 2; k++)
                {
                    int a = i + k, b = i + k + len / 2;
                    float tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - tr; im[b] = im[a] - ti;
                    re[a] += tr; im[a] += ti;
                    float ncr = cr * wr - ci * wi;
                    ci = cr * wi + ci * wr; cr = ncr;
                }
            }
        }
    }

    public void Dispose()
    {
        _disposed = true;
        Stop();
    }
}
