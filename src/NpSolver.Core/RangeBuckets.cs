namespace NpSolver;

using static Cards;

public enum RangeGrouping { Table, River, All, Opponent, Outcomes }

// Calibrate the private ranks to the hands that enter one heads-up pot.
// Each player can distinguish their own starting class and observations. The
// hidden opponent hand is integrated out before a single rank is assigned.
// No postflop betting actions, chart frequencies or held-out samples enter it.
internal sealed partial class RangeBuckets
{
    private readonly int[] state;
    private readonly int stride;
    private readonly int[] oopShift, ipShift;
    private readonly int width, riverBlocks;

    private struct Shares
    {
        public double Won, Total;
        public void Add(double weight, double win, double mass)
        {
            Won += weight * win;
            Total += weight * mass;
        }
    }

    public RangeBuckets(Runouts data, Equity eq, double[] oop, double[] ip, double[]? thirdFold,
        Runouts.Indexed? source, CancellationToken cancel, RangeGrouping grouping)
    {
        if (grouping is not (RangeGrouping.River or RangeGrouping.All or RangeGrouping.Opponent or RangeGrouping.Outcomes))
            throw new ArgumentException("Unknown grouping.");
        width = data.States;
        riverBlocks = data.RiverBlocks;
        stride = data.Cells / width;
        state = new int[data.Cells];
        for (int i = 0; i < state.Length; ++i) state[i] = i / width;
        var left = new Shares[stride * Classes];
        var right = new Shares[stride * Classes];
        int features = grouping is RangeGrouping.Opponent or RangeGrouping.Outcomes ? left.Length * Runouts.Rivers : 0;
        var leftRanks = new Shares[features];
        var rightRanks = new Shares[features];
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            cancel.ThrowIfCancellationRequested();
            int k = h * Classes + v;
            double a = eq.Deals[k] * (thirdFold?[k] ?? 1);
            double b = h == v ? 0 : eq.Deals[k] * (thirdFold?[v * Classes + h] ?? 1);
            // For counterfactual hands only the other seat's reach is relevant.
            double ah = a * ip[v], av = a * oop[h], bv = b * ip[h], bh = b * oop[v];
            if (ah + av + bv + bh == 0) continue;
            ReadOnlySpan<Runouts.Point> row = source == null ? data.Distributions[k] : source.Points(k);
            foreach (var p in row)
            {
                int x = h * stride + state[p.Index];
                int y = v * stride + state[data.Transpose[p.Index]];
                double w = p.Win, l = p.Loss, m = w + l;
                left[x].Add(ah, w, m);
                right[y].Add(av, l, m);
                left[y].Add(bv, l, m);
                right[x].Add(bh, w, m);
                if (features > 0)
                {
                    // The other seat's private rank is a histogram axis,
                    // never part of the key for our own policy.
                    int xy = x * Runouts.Rivers + y % Runouts.Rivers;
                    int yx = y * Runouts.Rivers + x % Runouts.Rivers;
                    leftRanks[xy].Add(ah, w, m);
                    rightRanks[yx].Add(av, l, m);
                    leftRanks[yx].Add(bv, l, m);
                    rightRanks[xy].Add(bh, w, m);
                }
            }
        }
        // If the estimation sample has no observations, retain the old rank.
        int[] Shifts(Shares[] table, Shares[] ranks, double[] own, int step)
        {
            var result = new int[table.Length];
            for (int i = 0; i < result.Length; ++i)
            {
                var p = table[i];
                if (p.Total <= 0) continue;
                int score = (int)Math.Round(1980 * p.Won / p.Total);
                result[i] = Strength.River(score) - i % Runouts.Rivers;
            }
            if (grouping != RangeGrouping.River)
                GroupEarlier(data, table, result, own, grouping == RangeGrouping.Outcomes ? ranks : [], cancel);
            if (features > 0) GroupShowdowns(table, ranks, result, own, cancel);
            if (step != 1) for (int i = 0; i < result.Length; ++i) result[i] *= step;
            return result;
        }
        oopShift = Shifts(left, leftRanks, oop, width);
        ipShift = Shifts(right, rightRanks, ip, 1);
    }

    // For a hand-aware response give the hero the entire original
    // observation as well. Merging signals must not artificially lower the
    // measured cost of the abstraction. The opponent mapping stays frozen.
    public int Remap(int oopHand, int ipHand, int index, int transpose, int refinedSeat = -1) =>
        index + (refinedSeat == 0 ? 0 : oopShift[oopHand * stride + state[index]]) +
        (refinedSeat == 1 ? 0 : ipShift[ipHand * stride + state[transpose]]);

    public int[] PolicyIndices(Joint.Street street, int seat, int hand, int group)
    {
        int step = width / street.Width;
        var ids = new int[street.Count];
        for (int i = 0; i < ids.Length; ++i)
        {
            int split = i / street.Width;
            int x = i % street.Width * step;
            int first = hand * stride + (group * riverBlocks + split) * width + x;
            int shift = seat == 0 ? oopShift[first] / width : ipShift[first];
            ids[i] = split * street.Width + (x + shift) / step;
        }
        return ids;
    }
}
