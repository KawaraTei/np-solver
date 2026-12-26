using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;

namespace NpSolver;

using static Cards;
using static Projection;

// Fix both opposing hand classes, then enumerate the legal deals for
// each hero hand. The 169 probabilities in a row have at most 8 distinct
// values, even when the opponents have common ranks. Store the exact
// doubles once per row and one lookup index per hand.
internal sealed class DealRows
{
    // The last lookup loads 16 indices and consumes only its low 8.
    private readonly byte[] indices = new byte[Classes * Classes * Stride + 8];
    private readonly double[] table = new double[Classes * Classes * 8];
    private readonly float[] pair = new float[Classes * Classes * Stride];
    private readonly float[] three = new float[Classes * Classes * Stride];

    public static bool Supported => Avx512F.IsSupported && Vector512.IsHardwareAccelerated;

    public DealRows(ThreeWayChance data)
    {
        for (int v = 0; v < Classes; ++v)
        for (int z = 0; z < Classes; ++z)
        {
            int id = v * Classes + z, count = 0;
            var row = table.AsSpan(8 * id, 8);
            for (int h = 0; h < Classes; ++h)
            {
                int i = ThreeWayChance.At(h, v, z), j = id * Stride + h;
                double m = (double)data.Deals[i] / (Combos(h) * Remaining * ThreeWayChance.Last);
                int index = row[..count].IndexOf(m);
                if (index < 0)
                {
                    if (count == row.Length) throw new InvalidDataException("Unexpected private deal counts.");
                    row[index = count++] = m;
                }
                indices[j] = (byte)index;
                three[j] = data.Share[i];
                pair[j] = data.Pair[i];
            }
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private Vector512<double> Mass(Vector512<double> row, nuint start)
    {
        var codes = Vector128.LoadUnsafe(ref MemoryMarshal.GetArrayDataReference(indices), start);
        return Avx512F.PermuteVar8x64(row, Avx512F.ConvertToVector512Int64(codes));
    }

    public void Add(Span<double> values, int v, int z, double weight, FoldCondition? prior, int third)
    {
        int id = v * Classes + z;
        var row = Vector512.LoadUnsafe(ref table[id * 8]);
        nuint start = (nuint)(id * Stride);
        if (prior != null && third == 0) weight *= prior[v, z];
        var scale = Vector512.Create(weight);
        ref double acc = ref MemoryMarshal.GetReference(values);
        if (prior == null || third == 0)
            for (nuint h = 0; h < Stride; h += 8)
                (Vector512.LoadUnsafe(ref acc, h) + Mass(row, start + h) * scale).StoreUnsafe(ref acc, h);
        else
        {
            ref double p = ref prior.Weights[(third == 1 ? z : v) * Stride];
            for (nuint h = 0; h < Stride; h += 8)
                (Vector512.LoadUnsafe(ref acc, h) + Mass(row, start + h) *
                    Vector512.LoadUnsafe(ref p, h) * scale).StoreUnsafe(ref acc, h);
        }
    }

    // Recover the same doubles as the dense table, including the original
    // multiplication order for both the pot and any earlier fold.
    public void AddBoth(Span<double> chances, Span<double> values, int v, int z,
        double weight, double pot, bool all, FoldCondition? prior, int third)
    {
        int id = v * Classes + z;
        var row = Vector512.LoadUnsafe(ref table[id * 8]);
        nuint start = (nuint)(id * Stride);
        ref double acc = ref MemoryMarshal.GetReference(values);
        ref double prob = ref MemoryMarshal.GetReference(chances);
        ref float share = ref MemoryMarshal.GetArrayDataReference(all ? three : pair);
        double bet = weight * pot;
        if (prior != null && third == 0)
        {
            weight *= prior[v, z];
            bet *= prior[v, z];
        }
        var scale = Vector512.Create(weight);
        var stake = Vector512.Create(bet);
        int offset = (third == 1 ? z : v) * Stride;
        for (nuint h = 0; h < Stride; h += 8)
        {
            var mass = Mass(row, start + h);
            var win = mass * Avx512F.ConvertToVector512Double(Vector256.LoadUnsafe(ref share, start + h));
            if (prior != null && third != 0)
            {
                var p = Vector512.LoadUnsafe(ref prior.Weights[offset], h);
                mass *= p;
                win *= p;
            }
            (Vector512.LoadUnsafe(ref prob, h) + mass * scale).StoreUnsafe(ref prob, h);
            (Vector512.LoadUnsafe(ref acc, h) + win * stake).StoreUnsafe(ref acc, h);
        }
    }
}
