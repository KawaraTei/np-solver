using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;

namespace NpSolver;

using static Cards;

// Regret matching creates many exactly zero actions. Keep their indices out of the
// two outer loops, but always evaluate all hero hands, including off-policy ones.
internal sealed class Range3
{
    public readonly double[] Weight = new double[Classes];
    public readonly int[] Ids = new int[Classes];
    public int Count { get; private set; }

    public void Set(double[] factors, Range3? from = null)
    {
        int count = 0;
        for (int i = 0; i < Classes; ++i)
        {
            double x = from == null ? factors[i] : from.Weight[i] * factors[i];
            Weight[i] = x;
            if (x > 0) Ids[count++] = i;
        }
        Count = count;
    }
}

// A single read-only copy is shared by all concurrent solves. The dense dimension
// is hero's hand. Inputs are the two opponents' (possibly folded) reach vectors.
public sealed class Projection
{
    private const int Stride = 176; // round 169 up to a whole 512-bit vector
    private const int Length = Stride * Classes * Classes;
    private readonly double[] mass = new double[Length];
    private readonly double[] three = new double[Length];
    private readonly double[] pair = new double[Length];
    internal readonly Equity Eq;
    internal readonly ThreeWayChance Table;

    public Projection(Equity eq, ThreeWayChance table)
    {
        Eq = eq;
        Table = table;
        for (int h = 0; h < Classes; h++)
        for (int v = 0; v < Classes; v++)
        for (int z = 0; z < Classes; z++)
        {
            int i = ThreeWayChance.At(h, v, z), j = (v * Classes + z) * Stride + h;
            double m = (double)table.Deals[i] / (Combos(h) * Remaining * ThreeWayChance.Last);
            mass[j] = m;
            three[j] = m * table.Share[i];
            pair[j] = m * table.Pair[i];
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void Add(Span<double> dest, double[] src, int offset, double weight)
    {
        if (Vector512.IsHardwareAccelerated)
        {
            ref double d = ref MemoryMarshal.GetReference(dest);
            ref double s = ref src[offset];
            var multiplier = Vector512.Create(weight);
            for (nuint i = 0; i < Stride; i += 8)
                (Vector512.LoadUnsafe(ref d, i) + Vector512.LoadUnsafe(ref s, i) * multiplier).StoreUnsafe(ref d, i);
            return;
        }
        var scale = new Vector<double>(weight);
        for (int i = 0; i < Stride; i += Vector<double>.Count)
        {
            var v = new Vector<double>(src, offset + i);
            var slice = dest.Slice(i);
            (new Vector<double>(slice) + v * scale).CopyTo(slice);
        }
    }

    internal void Probability(Range3 x, Range3 y, double[] dest, double payoff = 1)
    {
        if (payoff == 0 || x.Count == 0 || y.Count == 0) { Array.Clear(dest); return; }
        Span<double> values = stackalloc double[Stride];
        values.Clear();
        for (int i = 0; i < x.Count; ++i)
        {
            int v = x.Ids[i];
            double xv = x.Weight[v] * payoff;
            for (int j = 0; j < y.Count; ++j)
            {
                int z = y.Ids[j];
                Add(values, mass, (v * Classes + z) * Stride, xv * y.Weight[z]);
            }
        }
        values[..Classes].CopyTo(dest);
    }

    // At a two-way continuation x is the live opponent and y the folded one.
    // Postflop values are expressed as increments over checking through to showdown.
    internal void Showdown(Range3 x, Range3 y, double[] dest, bool all, double pot, double cost, double[]? adjustment)
    {
        if (x.Count == 0 || y.Count == 0) { Array.Clear(dest); return; }
        Span<double> values = stackalloc double[Stride];
        Span<double> chances = stackalloc double[Stride];
        values.Clear();
        chances.Clear();
        var wins = all ? three : pair;
        bool byOpponent = !all && adjustment != null;
        for (int i = 0; i < x.Count; ++i)
        {
            int v = x.Ids[i];
            double xv = x.Weight[v];
            if (byOpponent) chances.Clear();
            for (int j = 0; j < y.Count; ++j)
            {
                int z = y.Ids[j];
                int start = (v * Classes + z) * Stride;
                double w = xv * y.Weight[z];
                Add(chances, mass, start, w);
                Add(values, wins, start, w * pot);
            }
            if (byOpponent)
                for (int h = 0; h < Classes; h++)
                    values[h] += chances[h] * (adjustment![v * Classes + h] - cost);
        }
        for (int h = 0; h < Classes; h++)
            dest[h] = byOpponent ? values[h] : values[h] + chances[h] * ((adjustment?[h] ?? 0) - cost);
    }

    // Probability that a third hand took its observed action, conditioned on two
    // known live classes. Used to condition the postflop joint distribution.
    internal double[] FoldWeights(double[] range)
    {
        double[] weights = new double[Classes * Classes];
        for (int h = 0; h < Classes; h++)
        for (int v = h; v < Classes; v++)
        {
            int i = h * Classes + v;
            double sum = 0;
            for (int z = 0; z < Classes; z++)
                sum += Table.Deals[i * Classes + z] * range[z];
            weights[i] = weights[v * Classes + h] = sum / (Eq.Deals[i] * ThreeWayChance.Last);
        }
        return weights;
    }
}
