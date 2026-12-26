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
    internal const int Stride = 176; // round 169 up to a whole 512-bit vector
    private readonly DealRows? rows;
    private const int Length = Stride * Classes * Classes;
    private readonly double[] mass;
    private readonly double[] three;
    private readonly double[] pair;
    internal readonly Equity Eq;
    internal readonly ThreeWayChance Table;

    public Projection(Equity eq, ThreeWayChance table) : this(eq, table, DealRows.Supported) { }

    internal Projection(Equity eq, ThreeWayChance table, bool useRows)
    {
        Eq = eq;
        Table = table;
        if (useRows && DealRows.Supported)
        {
            rows = new(table);
            mass = three = pair = [];
            return;
        }
        mass = new double[Length];
        three = new double[Length];
        pair = new double[Length];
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

    // third = 0, 1, 2 means hero, x, y respectively. When the last seat is
    // hero the weight is independent of the hero's cards, otherwise it varies
    // across the contiguous dimension.
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void AddConditional(Span<double> dest, double[] src, int offset, double weight,
        FoldCondition? prior, int third, int v, int z)
    {
        if (prior == null) { Add(dest, src, offset, weight); return; }
        if (third == 0) { Add(dest, src, offset, weight * prior[v, z]); return; }
        int start = (third == 1 ? z : v) * Stride;
        if (Vector512.IsHardwareAccelerated)
        {
            ref double d = ref MemoryMarshal.GetReference(dest);
            ref double s = ref src[offset];
            ref double p = ref prior.Weights[start];
            var multiplier = Vector512.Create(weight);
            for (nuint i = 0; i < Stride; i += 8)
                (Vector512.LoadUnsafe(ref d, i) + Vector512.LoadUnsafe(ref s, i) *
                    Vector512.LoadUnsafe(ref p, i) * multiplier).StoreUnsafe(ref d, i);
            return;
        }
        for (int i = 0; i < Classes; ++i) dest[i] += src[offset + i] * prior.Weights[start + i] * weight;
    }

    internal void Probability(Range3 x, Range3 y, double[] dest, double payoff = 1,
        FoldCondition? prior = null, int third = 0)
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
                double w = xv * y.Weight[z];
                if (rows != null) rows.Add(values, v, z, w, prior, third);
                else AddConditional(values, mass, (v * Classes + z) * Stride, w, prior, third, v, z);
            }
        }
        values[..Classes].CopyTo(dest);
    }

    // At a two-way continuation x is the live opponent and y the folded one.
    // Postflop values are expressed as increments over checking through to showdown.
    internal void Showdown(Range3 x, Range3 y, double[] dest, bool all, double pot, double cost, double[]? adjustment,
        FoldCondition? prior = null, int third = 0)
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
                if (rows != null) rows.AddBoth(chances, values, v, z, w, pot, all, prior, third);
                else
                {
                    AddConditional(chances, mass, start, w, prior, third, v, z);
                    AddConditional(values, wins, start, w * pot, prior, third, v, z);
                }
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
    internal double[] FoldWeights(double[] range, FoldCondition? prior = null, int third = 0)
    {
        double[] weights = new double[Classes * Classes];
        for (int h = 0; h < Classes; h++)
        for (int v = h; v < Classes; v++)
        {
            int i = h * Classes + v;
            double sum = 0, reverse = 0;
            for (int z = 0; z < Classes; z++)
            {
                double w = Table.Deals[i * Classes + z] * range[z];
                if (prior == null || third == 0) sum += w;
                else
                {
                    sum += w * prior[third == 1 ? v : h, z];
                    reverse += w * prior[third == 1 ? h : v, z];
                }
            }
            if (prior == null || third == 0) reverse = sum *= prior?[h, v] ?? 1;
            double deals = Eq.Deals[i] * ThreeWayChance.Last;
            weights[i] = sum / deals;
            weights[v * Classes + h] = reverse / deals;
        }
        return weights;
    }
}
