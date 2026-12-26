using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace NpSolver;

// Each outer iteration starts a fresh preflop game. Only the blended
// continuation prices and the progress log have to survive a restart.
// Train again on the saved prices to reconstruct unrounded ranges, priors
// and the previous root strategy, not the rounded viewer export.
public sealed class RoundCheckpoint(string path, string identity, Action<string>? log = null,
    TimeSpan minimumInterval = default)
{
    internal readonly record struct Prices(double[]?[] Values, int Width);
    private const string Format = "np-round-1";
    private readonly List<Progress> history = [];
    private readonly Stopwatch elapsed = Stopwatch.StartNew();
    public IReadOnlyList<Progress> History => history;

    internal int Restore(IEnumerable<Prices> leaves, int rounds)
    {
        if (history.Count != 0) throw new InvalidOperationException("Use one checkpoint per solve.");
        if (!File.Exists(path)) return 0;
        var timer = Stopwatch.StartNew();
        try
        {
            var slots = leaves.ToArray();
            long maximum = 16384 + slots.Sum(s => s.Values.Length * (4L + sizeof(double) * s.Width));
            var file = new FileInfo(path);
            if (file.Length <= SHA256.HashSizeInBytes || file.Length > maximum)
                throw new InvalidDataException("Unexpected size.");
            var bytes = File.ReadAllBytes(path);
            int length = bytes.Length - SHA256.HashSizeInBytes;
            if (length <= 0 || !bytes.AsSpan(length).SequenceEqual(SHA256.HashData(bytes.AsSpan(0, length))))
                throw new InvalidDataException("Checksum mismatch.");
            using var stream = new MemoryStream(bytes, 0, length, false);
            using var reader = new BinaryReader(stream);
            if (reader.ReadString() != Format || reader.ReadString() != identity ||
                reader.ReadInt32() != rounds) throw new InvalidDataException("Different solve.");
            int last = reader.ReadInt32();
            if (last < 1 || last >= rounds) throw new InvalidDataException("Invalid round.");
            var progress = new List<Progress>();
            for (int i = 0; i <= last; ++i)
                progress.Add(new(i, reader.ReadDouble(), reader.ReadDouble(), reader.ReadDouble(), reader.ReadDouble()));

            // Check the entire layout before mutating any of the new game's prices.
            var pending = new List<(double[]?[] Values, int Index, double[] Data)>();
            foreach (var slot in slots)
            for (int i = 0; i < slot.Values.Length; ++i)
            {
                int n = reader.ReadInt32();
                if (n == 0 && slot.Values[i] == null) continue;
                if (n != slot.Width) throw new InvalidDataException("Different payoff dimensions.");
                var v = new double[n];
                stream.ReadExactly(MemoryMarshal.AsBytes(v.AsSpan()));
                pending.Add((slot.Values, i, v));
            }
            if (stream.Position != length) throw new InvalidDataException("Unexpected trailing data.");
            foreach (var (values, i, data) in pending)
            {
                if (values[i] is { } target) data.CopyTo(target, 0);
                else values[i] = data;
            }
            history.AddRange(progress);
            log?.Invoke($"Resuming {identity} after {last}/{rounds}, read {bytes.Length:N0} bytes in {timer.Elapsed.TotalSeconds:F3}s");
            return last;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException or FormatException)
        {
            log?.Invoke($"Ignoring checkpoint {identity}: {ex.Message}");
            return 0;
        }
    }

    internal void Record(Progress p, int rounds, IEnumerable<Prices> leaves)
    {
        if (p.Round != history.Count) throw new InvalidOperationException("Unexpected round sequence.");
        history.Add(p);
        if (p.Round == 0 || p.Round == rounds || elapsed.Elapsed < minimumInterval) return;
        elapsed.Restart();
        var timer = Stopwatch.StartNew();
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
            long size;
            using (var file = new FileStream(tmp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 65536))
            {
                using var writer = new BinaryWriter(file);
                writer.Write(Format);
                writer.Write(identity);
                writer.Write(rounds);
                writer.Write(p.Round);
                foreach (var step in history)
                {
                    writer.Write(step.Open);
                    writer.Write(step.Gain);
                    writer.Write(step.MaxPostGainFraction);
                    writer.Write(step.RangeDelta);
                }
                foreach (var slot in leaves)
                foreach (var v in slot.Values)
                {
                    writer.Write(v?.Length ?? 0);
                    if (v != null) writer.Write(MemoryMarshal.AsBytes(v.AsSpan()));
                }
                writer.Flush();
                file.Position = 0;
                var digest = SHA256.HashData(file);
                file.Write(digest);
                file.Flush(true);
                size = file.Length;
            }
            File.Move(tmp, path, true);
            log?.Invoke($"Saved {identity} round {p.Round}, {size:N0} bytes in {timer.Elapsed.TotalSeconds:F3}s");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // A full disk must not invalidate the last good round or the in-memory game.
            log?.Invoke($"Could not save checkpoint {identity}: {ex.Message}");
            Remove(tmp);
        }
    }

    public void Complete() => Remove(path);

    private void Remove(string file)
    {
        try { File.Delete(file); }
        catch (DirectoryNotFoundException) { /* A short solve may never create the checkpoint directory. */ }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            log?.Invoke($"Could not remove checkpoint {identity}: {ex.Message}");
        }
    }
}
