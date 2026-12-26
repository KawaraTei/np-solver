using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace NpSolver;

using static Cards;

// Indexed (hero, villain, third). Multiplicity accounts for all six private cards.
// Pair also conditions on the third hand, even though it no longer plays for the pot.
public sealed class ThreeWayChance
{
    public const int Last = 1128; // C(48,2)
    private const int Size = Classes * Classes * Classes;
    private const string Format = "NP-TRI-1";
    public static string CacheName(int samples, int seed) => $"{Format}-{samples}-{seed}.bin";
    public readonly ushort[] Deals = new ushort[Size];
    public readonly float[] Share = new float[Size];
    public readonly float[] Pair = new float[Size];
    public int Samples { get; }
    public int Seed { get; }
    public static int At(int h, int v, int z) => (h * Classes + v) * Classes + z;

    private ThreeWayChance(int samples, int seed)
    {
        if (samples is < 32 or > 131072) throw new ArgumentOutOfRangeException(nameof(samples));
        Samples = samples;
        Seed = seed;
    }

    public static ThreeWayChance Build(Equity eq, int samples, int seed, int workers, Action<string> log,
        CancellationToken cancel = default)
    {
        var result = new ThreeWayChance(samples, seed);
        var masks = Enumerable.Range(0, Classes).Select(k => All.Where(h => h.Id == k).Select(h => h.Mask).ToArray()).ToArray();
        int finished = 0;
        long triples = 0;
        var options = new ParallelOptions { MaxDegreeOfParallelism = workers, CancellationToken = cancel };
        Parallel.For(0, Classes, options, h =>
        {
            // All suits of the first holding are equivalent by a permutation of the deck.
            ulong a = masks[h][0];
            var pairs = new (ulong B, ulong C)[12 * 12];
            var rng = new DealRandom(seed, h);
            int legal = 0;
            for (int v = h; v < Classes; ++v)
            {
                cancel.ThrowIfCancellationRequested();
                for (int z = v; z < Classes; ++z)
                {
                    int n = 0;
                    foreach (ulong b in masks[v])
                    {
                        if ((a & b) != 0) continue;
                        foreach (ulong c in masks[z])
                            if (((a | b) & c) == 0) pairs[n++] = (b, c);
                    }
                    if (n == 0) continue;
                    legal++;
                    result.Sample(ref rng, a, pairs, n, h, v, z);
                }
            }
            Interlocked.Add(ref triples, legal);
            int rows = Interlocked.Increment(ref finished);
            if (rows % 25 == 0) log($"Three-hand rows {rows}/{Classes}");
        });
        log($"{triples:N0} legal class triples, {triples * samples:N0} sampled boards");
        result.Calibrate(eq);
        result.Validate(eq);
        return result;
    }

    private void Sample(ref DealRandom rng, ulong a, (ulong B, ulong C)[] pairs, int n, int h, int v, int z)
    {
        // Equity is counted in sixths for a three-way pot, halves for the heads-up pots.
        int x = 0, y = 0, xy = 0, yz = 0, zx = 0;
        for (int i = 0; i < Samples; i++)
        {
            var (b, c) = pairs[rng.Next(n)];
            ulong board = rng.Board(a | b | c);
            int s = HandRank.Evaluate(a | board);
            int t = HandRank.Evaluate(b | board);
            int u = HandRank.Evaluate(c | board);
            int best = Math.Max(s, Math.Max(t, u));
            int amount = 6 / ((s == best ? 1 : 0) + (t == best ? 1 : 0) + (u == best ? 1 : 0));
            if (s == best) x += amount;
            if (t == best) y += amount;
            xy += 1 + s.CompareTo(t);
            yz += 1 + t.CompareTo(u);
            zx += 1 + u.CompareTo(s);
        }
        int repeat = h == z ? 6 : h == v || v == z ? 2 : 1;
        int last = 6 * Samples - x - y;
        // Average permutations with the same class labels instead of assigning a
        // different Monte Carlo result to the first or second copy of that hand.
        Add(h, v, z, x, xy);
        Add(h, z, v, x, 2 * Samples - zx);
        Add(v, h, z, y, 2 * Samples - xy);
        Add(v, z, h, y, yz);
        Add(z, h, v, last, zx);
        Add(z, v, h, last, 2 * Samples - yz);
        void Add(int i, int j, int k, int three, int two)
        {
            int index = At(i, j, k);
            Deals[index] = (ushort)(n * Combos(h));
            Share[index] += (float)((double)three / (6 * Samples * repeat));
            Pair[index] += (float)((double)two / (2 * Samples * repeat));
        }
    }

    // Marginalizing over an unknown third hand must recover the exact HU equity.
    // Scale wins or losses, keeping the conditional estimate within [0,1].
    private void Calibrate(Equity eq)
    {
        for (int h = 0; h < Classes; h++)
        for (int v = h; v < Classes; v++)
        {
            double mass = 0;
            for (int z = 0; z < Classes; z++)
            {
                int k = At(h, v, z);
                mass += Deals[k] * (double)Pair[k];
            }
            double mean = mass / (eq.Deals[h * Classes + v] * Last);
            double target = eq.Share[h * Classes + v];
            for (int z = 0; z < Classes; z++)
            {
                int k = At(h, v, z);
                if (Deals[k] == 0) continue;
                double p = Pair[k];
                p = h == v ? .5 : mean > target ? p * target / mean : 1 - (1 - p) * ((1 - target) / (1 - mean));
                Pair[k] = (float)p;
                Pair[At(v, h, z)] = (float)(1 - p);
            }
        }
    }

    private void Validate(Equity eq)
    {
        for (int h = 0; h < Classes; h++)
        for (int v = 0; v < Classes; v++)
        {
            int count = 0;
            double wins = 0;
            for (int z = 0; z < Classes; z++)
            {
                int k = At(h, v, z), l = At(v, h, z), m = At(z, h, v);
                if (Deals[k] != Deals[l] || Deals[k] != Deals[m] || Deals[k] > 1728)
                    throw new InvalidDataException("Bad three-hand counts.");
                if (Deals[k] == 0) continue;
                if (Share[k] is not (>= 0 and <= 1) || Pair[k] is not (>= 0 and <= 1) ||
                    Math.Abs(Share[k] + Share[l] + Share[m] - 1) > 1e-6 ||
                    Math.Abs(Pair[k] + Pair[l] - 1) > 1e-6)
                    throw new InvalidDataException("Invalid split pot.");
                count += Deals[k];
                wins += Deals[k] * (double)Pair[k];
            }
            if (count != eq.Deals[h * Classes + v] * Last || Math.Abs(wins / count - eq.Share[h * Classes + v]) > 1e-6)
                throw new InvalidDataException("Inconsistent third-hand marginal.");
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
                writer.Write(Format);
                writer.Write(Samples);
                writer.Write(Seed);
                writer.Write(MemoryMarshal.AsBytes(Deals.AsSpan()));
                writer.Write(MemoryMarshal.AsBytes(Share.AsSpan()));
                writer.Write(MemoryMarshal.AsBytes(Pair.AsSpan()));
            }
            File.Move(tmp, path, true);
        }
        finally { File.Delete(tmp); }
    }

    public static ThreeWayChance Load(string path, Equity eq)
    {
        using var reader = new BinaryReader(File.OpenRead(path));
        if (reader.ReadString() != Format) throw new InvalidDataException("Three-way cache version.");
        var result = new ThreeWayChance(reader.ReadInt32(), reader.ReadInt32());
        reader.BaseStream.ReadExactly(MemoryMarshal.AsBytes(result.Deals.AsSpan()));
        reader.BaseStream.ReadExactly(MemoryMarshal.AsBytes(result.Share.AsSpan()));
        reader.BaseStream.ReadExactly(MemoryMarshal.AsBytes(result.Pair.AsSpan()));
        if (reader.BaseStream.Position != reader.BaseStream.Length) throw new InvalidDataException("Three-way cache length.");
        result.Validate(eq);
        return result;
    }
}

// Each work item owns a stream so thread scheduling cannot affect the samples.
internal struct DealRandom
{
    private ulong state;
    public DealRandom(int seed, int stream)
    {
        state = ((ulong)(uint)seed << 32) | (uint)stream;
        state ^= 0x9e3779b97f4a7c15UL;
        if (state == 0) state = 1;
        for (int i = 0; i < 8; i++) Next(52);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public int Next(int bound)
    {
        // xorshift64* with multiply-high range reduction.
        ulong x = state;
        x ^= x >> 12;
        x ^= x << 25;
        state = x ^ (x >> 27);
        ulong r = unchecked(state * 2685821657736338717UL) >> 32;
        return (int)((r * (uint)bound) >> 32);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public ulong Board(ulong used)
    {
        ulong board = 0;
        for (int i = 0; i < 5; i++)
        {
            ulong bit;
            do bit = 1UL << Next(52); while (((used | board) & bit) != 0);
            board |= bit;
        }
        return board;
    }
}
