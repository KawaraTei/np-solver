using System.Runtime.Intrinsics;

namespace NpSolver;

using static Cards;
using static Runouts;

// Condition the postflop chance model on *both* preflop ranges at a call.
// Preflop hands are forgotten after the call. Street observations are retained.
internal sealed class Joint
{
    // Width is one square chance block. A river information set may also
    // distinguish a new public observation within the current flop group.
    public sealed class Street(int n, int groups, int splits = 1)
    {
        public readonly int Size = n * groups * splits, Width = n, Count = n * splits, Splits = splits;
        public readonly double[][] Mass = [new double[n * n * groups * splits], new double[n * n * groups * splits]];
        public readonly double[][] Win = [new double[n * n * groups * splits], new double[n * n * groups * splits]];
        public readonly double[][]? WinT = Maths.UsesColumns(n) ?
            [new double[n * n * groups * splits], new double[n * n * groups * splits]] : null;
        private RiverProducts? packed;

        internal void Pack(int group)
        {
            if (!RiverProducts.Supports(Width)) return;
            packed ??= new RiverProducts(Width, Count);
            packed.Pack(this, group);
        }
        internal void Invalidate() => packed?.Invalidate();

        public void Multiply(int hero, bool showdown, double[] reach, double[] result, int group = 0)
        {
            if (packed?.Group == group && reach.Length == Count && result.Length >= Count)
            {
                packed.Multiply(hero, showdown, reach, result);
                return;
            }
            var matrix = showdown ? Win[hero] : Mass[hero];
            if (WinT == null) Maths.Product(matrix, reach, result, Width, group * Count);
            else Maths.ChanceProduct(matrix, showdown ? WinT[hero] : Mass[1 - hero], reach, result, Width, group * Count);
        }
    }

    public readonly Street[] Streets;
    public Street River => Streets[^1];
    public readonly int Flops;
    public readonly int States;
    public double Deals { get; private set; }
    private readonly Runouts.Indexed? indexed;
    internal RangeBuckets? Buckets { get; private set; }

    public Joint(Runouts runouts, Equity eq, double[] oop, double[] ip, double[]? thirdFold = null,
        Runouts.Indexed? indexed = null, RangeBuckets? buckets = null)
    {
        this.indexed = indexed;
        Buckets = buckets;
        int groups = runouts.PublicFlops, width = runouts.States;
        Flops = runouts.Flops * groups;
        States = width * groups * runouts.RiverBlocks;
        var flop = new Street(runouts.Flops, groups);
        var river = new Street(width, groups, runouts.RiverBlocks);
        Streets = runouts.Turns == 1 ? [flop, river] :
            [flop, new(runouts.Flops * runouts.Turns, groups), river];
        Condition(runouts, eq, oop, ip, thirdFold);
    }

    internal void Recondition(Runouts runouts, Equity eq, double[] oop, double[] ip, double[]? thirdFold,
        RangeBuckets? buckets, int refinedSeat = -1)
    {
        Buckets = buckets;
        River.Invalidate();
        // The transpose and the reverse river matrices are fully assigned.
        // Clear just the accumulators before adding the next ranges.
        foreach (var street in Streets)
        {
            Array.Clear(street.Mass[0]);
            Array.Clear(street.Win[0]);
            if (street == River) continue;
            Array.Clear(street.Mass[1]);
            Array.Clear(street.Win[1]);
        }
        Condition(runouts, eq, oop, ip, thirdFold, refinedSeat);
    }

    private void Condition(Runouts runouts, Equity eq, double[] oop, double[] ip, double[]? thirdFold,
        int refinedSeat = -1)
    {
        int groups = runouts.PublicFlops, width = runouts.States;
        var buckets = Buckets;
        var mass = River.Mass[0];
        var win = River.Win[0];
        double total = 0;
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            int k = h * Classes + v;
            double a = oop[h] * ip[v] * (eq.Deals[k] * (thirdFold?[k] ?? 1));
            // A previous fold conditioned on two *roles* can make this
            // multiplier asymmetric when one of those roles has since folded.
            double b = h == v ? 0 : oop[v] * ip[h] * (eq.Deals[k] * (thirdFold?[v * Classes + h] ?? 1));
            if (a + b == 0) continue;
            total += a + b;
            ReadOnlySpan<Point> row = indexed == null ? runouts.Distributions[k] : indexed.Points(k);
            foreach (var p in row)
            {
                int i = p.Index, j = runouts.Transpose[i];
                if (buckets != null)
                    (i, j) = (buckets.Remap(h, v, i, j, refinedSeat), buckets.Remap(v, h, j, i, refinedSeat));
                double w = p.Win, l = p.Loss;
                mass[i] += a * (w + l);
                mass[j] += b * (w + l);
                win[i] += a * w;
                win[j] += b * l;
            }
        }
        if (!(total > 0)) throw new InvalidOperationException("Empty postflop ranges.");
        Deals = total;
        for (int block = 0; block < groups * River.Splits; ++block)
        for (int x = 0; x < width; ++x)
        for (int y = 0; y < width; ++y)
        {
            int i = (block * width + x) * width + y, j = runouts.Transpose[i];
            mass[i] /= total;
            win[i] /= total;
            River.Mass[1][j] = mass[i];
            River.Win[1][j] = mass[i] - win[i];
            if (River.WinT != null)
            {
                River.WinT[0][j] = win[i];
                River.WinT[1][i] = River.Win[1][j];
            }
            // Sum over all possible river observations before the river.
            int group = block / River.Splits;
            for (int s = 0; s < Streets.Length - 1; ++s)
            {
                var street = Streets[s];
                int n = street.Width, stride = width / n;
                int f = (group * n + x / stride) * n + y / stride;
                int g = (group * n + y / stride) * n + x / stride;
                street.Mass[0][f] += mass[i];
                street.Win[0][f] += win[i];
                street.Mass[1][g] += mass[i];
                street.Win[1][g] += mass[i] - win[i];
            }
        }
    }
}

// Once the two postflop strategies are fixed, the payoff is affine in showdown
// equity for each bucket pair: offset[player] + share[player] * showdown pot.
internal sealed class ReturnTable(int cells)
{
    public readonly double[] Oop = new double[cells];
    public readonly double[] Ip = new double[cells];
    public readonly double[] Pot = new double[cells];
    public readonly double[] Visits = new double[cells];
    private (Vector256<double> Offset, Vector256<double> Pot)[]? packed;

    internal void Clear()
    {
        Array.Clear(Oop);
        Array.Clear(Ip);
        Array.Clear(Pot);
        Array.Clear(Visits);
    }

    public void Apply(Runouts data, CallPayoff leaf, Equity eq, double blend, RangeBuckets? buckets = null)
    {
        // With range-dependent ranks, the reverse game uses a different
        // mapping. Its prices cannot be packed using just the transpose.
        if (buckets == null && Vector256.IsHardwareAccelerated)
        {
            ApplyBothOrders(data, leaf, eq, blend);
            return;
        }
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            double x = 0, y = 0, reverseX = 0, reverseY = 0;
            foreach (var p in data.Distributions[h * Classes + v])
            {
                int i = p.Index, j = data.Transpose[i];
                if (buckets != null)
                    (i, j) = (buckets.Remap(h, v, i, j), buckets.Remap(v, h, j, i));
                double w = p.Win, l = p.Loss, m = w + l;
                x += m * Oop[i] + w * Pot[i];
                y += m * Ip[i] + l * Pot[i];
                reverseX += m * Oop[j] + l * Pot[j];
                reverseY += m * Ip[j] + w * Pot[j];
            }
            leaf.Set(eq, h, v, x, y, blend);
            if (v != h) leaf.Set(eq, v, h, reverseX, reverseY, blend);
        }
    }

    // Pack the two seat orders together before the long runout scan. Reading
    // one cache line per point avoids four scattered loads of the transpose.
    private void ApplyBothOrders(Runouts data, CallPayoff leaf, Equity eq, double blend)
    {
        var prices = packed ??= new (Vector256<double> Offset, Vector256<double> Pot)[Oop.Length];
        for (int i = 0; i < prices.Length; ++i)
        {
            int j = data.Transpose[i];
            prices[i] = (Vector256.Create(Oop[i], Ip[i], Oop[j], Ip[j]),
                Vector256.Create(Pot[i], Pot[i], Pot[j], Pot[j]));
        }
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            var value = Vector256<double>.Zero;
            foreach (var p in data.Distributions[h * Classes + v])
            {
                ref var price = ref prices[p.Index];
                double w = p.Win, l = p.Loss;
                value += price.Offset * (w + l) + price.Pot * Vector256.Create(w, l, l, w);
            }
            leaf.Set(eq, h, v, value[0], value[1], blend);
            if (v != h) leaf.Set(eq, v, h, value[2], value[3], blend);
        }
    }
}
