using System.Runtime.InteropServices;

namespace NpSolver;

using static Cards;

// Sparse joint distribution for a pair of starting classes. Entries for i <= j only.
// X is the lower indexed hand, Y the other. Ties split their mass between the two.
public sealed class Runouts
{
    public const int Rivers = 8;
    private const string Format = "NP-RUNOUT-1";
    private const string TurnFormat = "NP-TURN-1";
    public static string CacheName(int flops, int samples, int seed, int turns = 1) => turns == 1
        ? $"{Format}-{flops}-{samples}-{seed}.bin" : $"{TurnFormat}-{flops}-{turns}-{samples}-{seed}.bin";
    public int Flops { get; }
    public int Turns { get; }
    public int States => Flops * Turns * Rivers;
    public int Samples { get; }
    public int Seed { get; }
    internal readonly record struct Point(int Index, float Win, float Loss);
    internal readonly Point[][] Distributions = new Point[Classes * Classes][];
    internal int[] Transpose { get; }

    private Runouts(int flops, int samples, int seed, int turns)
    {
        if (flops is < 4 or > 24 || samples is < 1 or > 64 || turns is < 1 or > 8 || flops * turns > 64)
            throw new ArgumentException("Invalid runout settings.");
        Flops = flops;
        Samples = samples;
        Seed = seed;
        Turns = turns;
        Transpose = new int[States * States];
        for (int i = 0; i < States; i++)
        for (int j = 0; j < States; j++) Transpose[i * States + j] = j * States + i;
    }

    public static Runouts Build(Equity eq, int flops, int samples, int seed, int threads, Action<string> log,
        CancellationToken cancel = default, int turns = 1)
    {
        if (threads is < 1 or > 32) throw new ArgumentOutOfRangeException(nameof(threads));
        var result = new Runouts(flops, samples, seed, turns);
        var data = Strength.Build(flops, threads, log, cancel);
        var options = new ParallelOptions { MaxDegreeOfParallelism = threads, CancellationToken = cancel };
        var buckets = turns == 1 ? null : TurnBuckets.Build(data, flops, turns, options, log);
        log($"Sampling {samples} opponent(s) per holding, board orbit and flop subset");
        int finished = 0;
        Parallel.For(0, Classes, options, h =>
        {
            result.SampleRow(h, data, buckets, eq, cancel);
            int n = Interlocked.Increment(ref finished);
            if (n % 25 == 0) log($"Runout rows {n}/{Classes}");
        });
        result.Validate(eq);
        return result;
    }

    // Each worker owns a full row. Rejecting incompatible deals instead of retrying
    // preserves the correct conditional frequency because all deals have equal mass.
    private void SampleRow(int h, Strength.Table data, TurnBuckets? turns, Equity eq, CancellationToken cancel)
    {
        var hands = Enumerable.Range(0, Pairs).Where(i => All[i].Id == h).ToArray();
        var rng = new Random(unchecked(Seed + h * 7919));
        int size = States * States;
        var counts = new (int Win, int Loss)[(Classes - h) * size];
        int boardNumber = 0;
        foreach (var board in data.Boards)
        {
            if (++boardNumber % 2048 == 0) cancel.ThrowIfCancellationRequested();
            foreach (int i in hands)
            {
                int x = board.Scores[i];
                if (x == 0) continue;
                ulong mask = All[i].Mask;
                for (int f = 0; f < board.Flops.Length; ++f)
                {
                    int flop = board.Flops[f], fx = data.FlopClass[flop + i];
                    int bx = fx * Rivers + (x & 7);
                    int turn0 = 0, turn1 = 0, second = bx;
                    if (turns != null)
                    {
                        turn0 = turns.Row(boardNumber - 1, f, 0);
                        turn1 = turns.Row(boardNumber - 1, f, 1);
                        if ((Samples & 1) != 0 && rng.Next(2) != 0) (turn0, turn1) = (turn1, turn0);
                        bx = (fx * Turns + turns.State(turn0, i, fx)) * Rivers + (x & 7);
                        second = (fx * Turns + turns.State(turn1, i, fx)) * Rivers + (x & 7);
                    }
                    for (int m = 0; m < Samples; ++m)
                    {
                        int j = rng.Next(Pairs);
                        int y = board.Scores[j], v = All[j].Id;
                        if (v < h || y == 0 || (All[j].Mask & mask) != 0) continue;
                        int fy = data.FlopClass[flop + j];
                        int ix = bx;
                        if (turns != null)
                        {
                            bool other = (m & 1) != 0;
                            if (other) ix = second;
                            fy = fy * Turns + turns.State(other ? turn1 : turn0, j, fy);
                        }
                        int by = fy * Rivers + (y & 7);
                        int w = board.Weight;
                        int win = (x >> 3).CompareTo(y >> 3) + 1;
                        int a = w * win, b = w * (2 - win);
                        ref var item = ref counts[(v - h) * size + ix * States + by];
                        item.Win += a;
                        item.Loss += b;
                        if (v == h)
                        {
                            ref var reverse = ref counts[by * States + ix];
                            reverse.Win += b;
                            reverse.Loss += a;
                        }
                    }
                }
            }
        }
        for (int v = h; v < Classes; ++v)
        {
            var slice = counts.AsSpan((v - h) * size, size);
            long wins = 0, losses = 0;
            int length = 0;
            foreach (var c in slice)
            {
                wins += c.Win;
                losses += c.Loss;
                if ((c.Win | c.Loss) != 0) length++;
            }
            if (wins <= 0 || losses <= 0) throw new InvalidDataException("Insufficient chance samples.");
            // Post-stratify to exact preflop equity. Checking down is consequently
            // independent of the seed, while betting values still have sampling error.
            int k = h * Classes + v;
            double p = eq.Share[k];
            var row = new Point[length];
            int pos = 0;
            for (int xy = 0; xy < size; ++xy)
            {
                var c = slice[xy];
                if ((c.Win | c.Loss) != 0)
                    row[pos++] = new(xy, (float)(c.Win * p / wins), (float)(c.Loss * (1 - p) / losses));
            }
            Distributions[k] = row;
        }
    }

    public void Save(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var writer = new BinaryWriter(File.Create(tmp)))
            {
                writer.Write(Turns == 1 ? Format : TurnFormat);
                if (Turns != 1) writer.Write(Turns);
                writer.Write(Flops);
                writer.Write(Samples);
                writer.Write(Seed);
                foreach (var row in Distributions)
                {
                    if (row == null) continue;
                    writer.Write(row.Length);
                    writer.Write(MemoryMarshal.AsBytes(row.AsSpan()));
                }
            }
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }

    public static Runouts Load(string path, Equity eq)
    {
        using var reader = new BinaryReader(File.OpenRead(path));
        int turns = reader.ReadString() switch {
            Format => 1, TurnFormat => reader.ReadInt32(),
            _ => throw new InvalidDataException("Incompatible runout cache.")
        };
        var result = new Runouts(reader.ReadInt32(), reader.ReadInt32(), reader.ReadInt32(), turns);
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            int length = reader.ReadInt32();
            if (length <= 0 || length > result.States * result.States)
                throw new InvalidDataException("Bad runout length.");
            var row = new Point[length];
            reader.BaseStream.ReadExactly(MemoryMarshal.AsBytes(row.AsSpan()));
            result.Distributions[h * Classes + v] = row;
        }
        if (reader.BaseStream.Position != reader.BaseStream.Length) throw new InvalidDataException("Unexpected cache data.");
        result.Validate(eq);
        return result;
    }

    private void Validate(Equity eq)
    {
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            int k = h * Classes + v, prev = -1;
            double x = 0, y = 0;
            foreach (var point in Distributions[k])
            {
                if (point.Index <= prev || point.Index >= States * States || !(point.Win >= 0 && point.Loss >= 0))
                    throw new InvalidDataException("Invalid chance distribution.");
                x += point.Win;
                y += point.Loss;
                prev = point.Index;
            }
            if (Math.Abs(x + y - 1) > 1e-6 || Math.Abs(x - eq.Share[k]) > 1e-6)
                throw new InvalidDataException($"Equity calibration error {h} / {v}.");
        }
    }
}
