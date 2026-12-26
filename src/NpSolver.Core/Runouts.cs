using System.Buffers;
using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO.MemoryMappedFiles;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace NpSolver;

using static Cards;

public enum RiverSignal { None, Flush, FourStraight }

// Sparse joint distribution for a pair of starting classes. Entries for i <= j only.
// X is the lower indexed hand, Y the other. Ties split their mass between the two.
public sealed class Runouts : IDisposable
{
    public const int Rivers = 8;
    private const string Format = "NP-RUNOUT-1";
    private const string TurnFormat = "NP-TURN-1";
    private const string PublicFormat = "NP-FLOP-HIGH-1";
    private const string SignalFormat = "NP-RIVER-1";
    private const string DistributionFormat = "NP-FLOP-DIST-1";
    public const int MaxDraws = 16;
    private static string WeightedFormat(int draws) => $"NP-BEST{draws}-1";
    public static string CacheName(int flops, int samples, int seed, int turns = 1, int publicFlops = 1,
        int strengthDraws = 1, RiverSignal signal = RiverSignal.None, FlopSignal flop = FlopSignal.High) =>
        flop == FlopSignal.Distribution ? $"{DistributionFormat}-{signal}-{strengthDraws}-{publicFlops}-{flops}-{turns}-{samples}-{seed}.bin" :
        signal != RiverSignal.None ? $"{SignalFormat}-{signal}-{strengthDraws}-{publicFlops}-{flops}-{turns}-{samples}-{seed}.bin" :
        strengthDraws > 1 ? $"{WeightedFormat(strengthDraws)}-{publicFlops}-{flops}-{turns}-{samples}-{seed}.bin" :
        publicFlops > 1 ? $"{PublicFormat}-{publicFlops}-{flops}-{turns}-{samples}-{seed}.bin" :
        turns == 1 ? $"{Format}-{flops}-{samples}-{seed}.bin" : $"{TurnFormat}-{flops}-{turns}-{samples}-{seed}.bin";
    public int Flops { get; }
    public int PublicFlops { get; }
    public int Turns { get; }
    public int StrengthDraws { get; }
    public RiverSignal Signal { get; }
    public FlopSignal Flop { get; }
    public string Name => CacheName(Flops, Samples, Seed, Turns, PublicFlops, StrengthDraws, Signal, Flop);
    // Reclassification is a solve option, independent of the sampled cards.
    internal RangeGrouping Grouping { get; private set; }
    public int RiverBlocks => Signal == RiverSignal.None ? 1 : 2;
    // Players observe the same public class. Distributions store only the
    // diagonal blocks of the hypothetical (public x private)^2 matrix.
    public int States => Flops * Turns * Rivers;
    internal int Cells => PublicFlops * RiverBlocks * States * States;
    public int Samples { get; }
    public int Seed { get; }
    internal readonly record struct Point(int Index, float Win, float Loss);
    private readonly Point[][] distributions = new Point[Classes * Classes][];
    private MappedRows? mapped;

    // Consume the span before reading the next row on this thread.
    internal ReadOnlySpan<Point> Points(int key) => mapped == null ? distributions[key] : mapped.Points(key);
    public void Dispose() => mapped?.Dispose();
    internal int[] Transpose { get; }
    // One buffer pair per simultaneous heads-up solve. The cache owns
    // the shape and lifetime of the arrays, including the public groups.
    internal readonly ConcurrentStack<(Joint Chance, ReturnTable Values)> Buffers = new();

    private Runouts(int flops, int samples, int seed, int turns, int publicFlops, int strengthDraws,
        RiverSignal signal, FlopSignal flop)
    {
        if (flops is < 4 or > 24 || samples is < 1 or > 64 || turns is < 1 or > 8 ||
            flops * turns > 64 || publicFlops is not (1 or 2 or 4) || strengthDraws is < 1 or > MaxDraws ||
            !Enum.IsDefined(signal) || !Enum.IsDefined(flop) || (flop != FlopSignal.High && publicFlops == 1))
            throw new ArgumentException("Invalid runout settings.");
        Flops = flops;
        Samples = samples;
        Seed = seed;
        Turns = turns;
        PublicFlops = publicFlops;
        StrengthDraws = strengthDraws;
        Signal = signal;
        Flop = flop;
        Transpose = new int[Cells];
        for (int block = 0; block < Cells; block += States * States)
        for (int i = 0; i < States; i++)
        for (int j = 0; j < States; j++) Transpose[block + i * States + j] = block + j * States + i;
    }

    public static void Prepare(string path, Equity eq, int flops, int samples, int seed, int threads, Action<string> log,
        CancellationToken cancel = default, int turns = 1, int publicFlops = 1, int strengthDraws = 1,
        RiverSignal signal = RiverSignal.None, FlopSignal flop = FlopSignal.High)
    {
        if (threads is < 1 or > 32) throw new ArgumentOutOfRangeException(nameof(threads));
        var result = new Runouts(flops, samples, seed, turns, publicFlops, strengthDraws, signal, flop);
        var reference = strengthDraws > 1 ? Strength.BestOf(eq, strengthDraws) : null;
        var data = Strength.Build(flops, threads, log, cancel, reference);
        var blocks = result.FlopOffsets(data, reference, log, cancel);
        var options = new ParallelOptions { MaxDegreeOfParallelism = threads, CancellationToken = cancel };
        var buckets = turns == 1 ? null : TurnBuckets.Build(data, flops, turns, options, log, reference);
        log($"Sampling {samples} opponent(s) per holding, board orbit and flop subset");
        result.Write(path, writer =>
        {
            // A 16 x 3 game with four public groups needs up to 760 MiB
            // of counters per worker. Reuse them, and bound the number of
            // completed rows waiting to be written in canonical hand order.
            var buffers = new (int Win, int Loss)[threads][];
            int batch = 3 * threads;
            // Reuse the encoded output as well. A separate large array for
            // every pair would allocate another entire cache during sampling.
            var rows = Enumerable.Range(0, batch).Select(_ => new ArrayBufferWriter<byte>()).ToArray();
            for (int start = 0; start < Classes; start += batch)
            {
                int end = Math.Min(Classes, start + batch);
                int cursor = start - 1;
                Parallel.For(0, threads, options, worker =>
                {
                    for (int h; (h = Interlocked.Increment(ref cursor)) < end;)
                    {
                        int size = (Classes - h) * result.Cells;
                        var counts = buffers[worker];
                        if (counts == null) counts = buffers[worker] = new (int, int)[size];
                        else Array.Clear(counts, 0, size);
                        var row = rows[h - start];
                        row.ResetWrittenCount();
                        result.SampleRow(h, data, buckets, eq, blocks, counts, row, cancel);
                    }
                });
                for (int h = start; h < end; ++h)
                {
                    cancel.ThrowIfCancellationRequested();
                    writer.Write(rows[h - start].WrittenSpan);
                    if ((h + 1) % 25 == 0) log($"Runout rows {h + 1}/{Classes}");
                }
            }
            cancel.ThrowIfCancellationRequested();
        });
    }

    // Only the exposed three cards may determine the common information.
    // Never derive this key from the completed board or either private hand.
    private int[] FlopOffsets(Strength.Table data, long[]? reference, Action<string> log, CancellationToken cancel)
    {
        if (Flop == FlopSignal.Distribution)
        {
            var ids = FlopGroups.Cluster(data, Flops, PublicFlops, reference, log, cancel);
            for (int i = 0; i < ids.Length; ++i) ids[i] *= RiverBlocks * States * States;
            return ids;
        }
        var offsets = new int[22100];
        if (PublicFlops == 1) return offsets;
        for (int a = 2; a < 52; ++a)
        for (int b = 1; b < a; ++b)
        for (int c = 0; c < b; ++c)
        {
            int high = Math.Max(a % 13, Math.Max(b % 13, c % 13));
            int group = PublicFlops == 2 ? (high >= 11 ? 1 : 0) :
                high switch { 12 => 3, >= 10 => 2, >= 8 => 1, _ => 0 };
            offsets[BoardOrbits.FlopRow(a, b, c) / Pairs] = group * RiverBlocks * States * States;
        }
        return offsets;
    }

    // This bit is public only at the last street. Both players see the
    // same value, determined from the five board cards alone.
    internal static int RiverBlock(ulong board, RiverSignal signal)
    {
        if (signal == RiverSignal.None) return 0;
        if (signal == RiverSignal.Flush)
        {
            for (int s = 0; s < 4; ++s)
                if (System.Numerics.BitOperations.PopCount((board >> (13 * s)) & 8191) >= 3) return 1;
            return 0;
        }
        ulong ranks = (board | board >> 13 | board >> 26 | board >> 39) & 8191;
        // Add a second ace bit below the deuce for the A2345 window.
        ranks = ranks << 1 | ranks >> 12;
        for (int i = 0; i < 10; ++i)
            if (System.Numerics.BitOperations.PopCount((ranks >> i) & 31) >= 4) return 1;
        return 0;
    }

    // Each worker owns a full row. Rejecting incompatible deals instead of retrying
    // preserves the correct conditional frequency because all deals have equal mass.
    private void SampleRow(int h, Strength.Table data, TurnBuckets? turns, Equity eq, int[] blocks,
        (int Win, int Loss)[] counts, ArrayBufferWriter<byte> output, CancellationToken cancel)
    {
        var hands = Enumerable.Range(0, Pairs).Where(i => All[i].Id == h).ToArray();
        var rng = new Random(unchecked(Seed + h * 7919));
        int size = Cells;
        int boardNumber = 0;
        foreach (var board in data.Boards)
        {
            if (++boardNumber % 2048 == 0) cancel.ThrowIfCancellationRequested();
            int riverOffset = RiverBlock(board.Mask, Signal) * States * States;
            foreach (int i in hands)
            {
                int x = board.Scores[i];
                if (x == 0) continue;
                ulong mask = All[i].Mask;
                for (int f = 0; f < board.Flops.Length; ++f)
                {
                    int flop = board.Flops[f], fx = data.FlopClass[flop + i];
                    int block = blocks[flop / Pairs] + riverOffset;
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
                        ref var item = ref counts[(v - h) * size + block + ix * States + by];
                        item.Win += a;
                        item.Loss += b;
                        if (v == h)
                        {
                            ref var reverse = ref counts[block + by * States + ix];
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
            int bytes = sizeof(int) + length * Unsafe.SizeOf<Point>();
            var encoded = output.GetSpan(bytes)[..bytes];
            BinaryPrimitives.WriteInt32LittleEndian(encoded, length);
            var row = MemoryMarshal.Cast<byte, Point>(encoded[sizeof(int)..]);
            int pos = 0;
            for (int xy = 0; xy < size; ++xy)
            {
                var c = slice[xy];
                if ((c.Win | c.Loss) != 0)
                    row[pos++] = new(xy, (float)(c.Win * p / wins), (float)(c.Loss * (1 - p) / losses));
            }
            ValidatePair(eq, k, row);
            output.Advance(bytes);
        }
    }

    private void Write(string path, Action<BinaryWriter> writeRows)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var writer = new BinaryWriter(File.Create(tmp)))
            {
                if (Signal != RiverSignal.None || Flop == FlopSignal.Distribution)
                {
                    writer.Write(Flop == FlopSignal.Distribution ? DistributionFormat : SignalFormat);
                    writer.Write((int)Signal);
                    writer.Write(StrengthDraws);
                }
                else writer.Write(StrengthDraws > 1 ? WeightedFormat(StrengthDraws) : PublicFlops > 1 ? PublicFormat : Turns == 1 ? Format : TurnFormat);
                bool extra = Signal != RiverSignal.None || StrengthDraws > 1 || PublicFlops > 1;
                if (extra) writer.Write(PublicFlops);
                if (extra || Turns != 1) writer.Write(Turns);
                writer.Write(Flops);
                writer.Write(Samples);
                writer.Write(Seed);
                writeRows(writer);
            }
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }

    public static Runouts Load(string path, Equity eq, RangeGrouping grouping = RangeGrouping.Table, bool shared = false)
    {
        if (!Enum.IsDefined(grouping)) throw new ArgumentOutOfRangeException(nameof(grouping));
        using var file = File.OpenRead(path);
        using var reader = new BinaryReader(file);
        var index = shared ? new (long, int)[Classes * Classes] : null;
        var data = Read(reader, eq, index);
        if (index != null) data.mapped = new MappedRows(file, index);
        data.Grouping = grouping;
        return data;
    }

    // File-backed pages can be shared by independent solve processes. Read
    // from the same validated file, without a shared seek position or unsafe
    // pointers. Only a single row per participating thread is private.
    private sealed class MappedRows : IDisposable
    {
        private readonly (long Offset, int Length)[] index;
        private readonly MemoryMappedViewAccessor view;
        private readonly ThreadLocal<Point[]> buffer;

        public MappedRows(FileStream file, (long Offset, int Length)[] index)
        {
            this.index = index;
            int size = index.Max(e => e.Length);
            using var map = MemoryMappedFile.CreateFromFile(file, null, 0, MemoryMappedFileAccess.Read,
                HandleInheritability.None, leaveOpen: true);
            view = map.CreateViewAccessor(0, 0, MemoryMappedFileAccess.Read);
            buffer = new(() => new Point[size]);
        }

        public ReadOnlySpan<Point> Points(int key)
        {
            var (offset, length) = index[key];
            if (length == 0) throw new InvalidOperationException("Empty runout index.");
            var row = buffer.Value!.AsSpan(0, length);
            view.SafeMemoryMappedViewHandle.ReadSpan(checked((ulong)(offset + view.PointerOffset)), row);
            return row;
        }

        public void Dispose()
        {
            view.Dispose();
            buffer.Dispose();
        }
    }

    // Single-threaded diagnostics stream rows without keeping the entire file resident.
    internal sealed class Indexed
    {
        private readonly (long Offset, int Length)[] entries = new (long, int)[Classes * Classes];
        private readonly Stream input;
        private readonly Point[] buffer;
        public Runouts Layout { get; }

        public Indexed(BinaryReader reader, Equity eq)
        {
            input = reader.BaseStream;
            Layout = Read(reader, eq, entries);
            buffer = new Point[entries.Max(e => e.Length)];
        }

        public ReadOnlySpan<Point> Points(int key)
        {
            var (offset, length) = entries[key];
            if (length == 0) throw new InvalidOperationException("Empty runout index.");
            if (input.Position != offset) input.Position = offset;
            var row = buffer.AsSpan(0, length);
            input.ReadExactly(MemoryMarshal.AsBytes(row));
            return row;
        }
    }

    private static Runouts Read(BinaryReader reader, Equity eq, (long, int)[]? index)
    {
        var format = reader.ReadString();
        var flop = format == DistributionFormat ? FlopSignal.Distribution : FlopSignal.High;
        var signal = format is SignalFormat or DistributionFormat ? (RiverSignal)reader.ReadInt32() : RiverSignal.None;
        if (format == SignalFormat && signal == RiverSignal.None) throw new InvalidDataException("Missing river observation.");
        int draws = format is SignalFormat or DistributionFormat ? reader.ReadInt32() :
            Enumerable.Range(2, MaxDraws - 1).FirstOrDefault(n => format == WeightedFormat(n), 1);
        var (groups, turns) = format switch {
            Format => (1, 1), TurnFormat => (1, reader.ReadInt32()),
            PublicFormat or SignalFormat or DistributionFormat => (reader.ReadInt32(), reader.ReadInt32()),
            _ when draws > 1 => (reader.ReadInt32(), reader.ReadInt32()),
            _ => throw new InvalidDataException("Incompatible runout cache.")
        };
        var result = new Runouts(reader.ReadInt32(), reader.ReadInt32(), reader.ReadInt32(), turns, groups, draws, signal, flop);
        var scratch = index == null ? null : new Point[result.Cells];
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            int length = reader.ReadInt32();
            if (length <= 0 || length > result.Cells)
                throw new InvalidDataException("Bad runout length.");
            int k = h * Classes + v;
            var row = scratch ?? new Point[length];
            if (index == null) result.distributions[k] = row;
            else index[k] = (reader.BaseStream.Position, length);
            var points = row.AsSpan(0, length);
            reader.BaseStream.ReadExactly(MemoryMarshal.AsBytes(points));
            result.ValidatePair(eq, k, points);
        }
        if (reader.BaseStream.Position != reader.BaseStream.Length) throw new InvalidDataException("Unexpected cache data.");
        return result;
    }

    private void ValidatePair(Equity eq, int k, ReadOnlySpan<Point> row)
    {
        int prev = -1;
        double x = 0, y = 0;
        foreach (var point in row)
        {
            if (point.Index <= prev || point.Index >= Cells || !(point.Win >= 0 && point.Loss >= 0))
                throw new InvalidDataException("Invalid chance distribution.");
            x += point.Win;
            y += point.Loss;
            prev = point.Index;
        }
        if (Math.Abs(x + y - 1) > 1e-6 || Math.Abs(x - eq.Share[k]) > 1e-6)
            throw new InvalidDataException($"Equity calibration error {k / Classes} / {k % Classes}.");
    }
}
