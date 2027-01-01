using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.Intrinsics;

namespace NpSolver;

using static Cards;

// Action-major arrays. Counterfactual values include our opponent's reach, never our own.
internal sealed class Strategy
{
    public readonly double[][] Play;
    public readonly double[][] Value;
    public double[][] BestContinuation { get; private set; } = [];
    private readonly double[][] regret;
    private readonly double[][] sum;
    private readonly double[] total;
    private readonly bool sharedPlay;
    public int Count => Play.Length;

    public Strategy(int actions, int hands = Classes, Strategy? scratch = null)
    {
        Play = scratch?.Play ?? Matrix(actions, hands);
        sharedPlay = scratch != null;
        Value = scratch?.Value ?? Matrix(actions, hands);
        regret = Matrix(actions, hands);
        sum = Matrix(actions, hands);
        total = new double[hands];
        if (scratch == null) foreach (var row in Play) Array.Fill(row, 1.0 / actions);
    }

    // The last round of the small three-street comparison has one decision
    // per player at a time. Only regrets and reach averages persist for each
    // public history. Recreate play in shared buffers before traversing it.
    public void RestoreRiverPlay(bool average)
    {
        if (Count == 1) { Array.Fill(Play[0], 1); return; }
        if (Count > 2)
        {
            // With a raise available the response is at least three-way.
            // Zero-reach hands must also get this history's own live play.
            for (int i = 0; i < total.Length; ++i)
            {
                if (average && total[i] > 0)
                {
                    for (int a = 0; a < Count; ++a) Play[a][i] = sum[a][i] / total[i];
                    continue;
                }
                double positive = 0;
                for (int a = 0; a < Count; ++a) positive += Math.Max(0, regret[a][i]);
                double inverse = positive > 0 ? 1 / positive : 0;
                for (int a = 0; a < Count; ++a)
                    Play[a][i] = positive > 0 ? Math.Max(0, regret[a][i]) * inverse : 1.0 / Count;
            }
            return;
        }
        var first = Play[0];
        var second = Play[1];
        var x = regret[0];
        var y = regret[1];
        // The final street restores two policies for each ordered runout
        // on both traversals. The hands are independent; preserve the
        // scalar reciprocal and multiplication order, including zero ties.
        if (!average && Vector512.IsHardwareAccelerated && (total.Length & 7) == 0)
        {
            var zero = Vector512<double>.Zero;
            var one = Vector512<double>.One;
            var half = Vector512.Create(.5);
            for (int i = 0; i < total.Length; i += 8)
            {
                var a = Vector512.Max(zero, Vector512.LoadUnsafe(ref x[i]));
                var b = Vector512.Max(zero, Vector512.LoadUnsafe(ref y[i]));
                var scale = a + b;
                var any = Vector512.GreaterThan(scale, zero);
                var inv = one / Vector512.ConditionalSelect(any, scale, one);
                Vector512.ConditionalSelect(any, a * inv, half).StoreUnsafe(ref first[i]);
                Vector512.ConditionalSelect(any, b * inv, half).StoreUnsafe(ref second[i]);
            }
            return;
        }
        for (int i = 0; i < total.Length; ++i)
        {
            if (average && total[i] > 0)
            {
                first[i] = sum[0][i] / total[i];
                second[i] = sum[1][i] / total[i];
                continue;
            }
            double a = Math.Max(0, x[i]), b = Math.Max(0, y[i]);
            if (a + b > 0)
            {
                double inv = 1 / (a + b);
                first[i] = a * inv;
                second[i] = b * inv;
            }
            else first[i] = second[i] = .5;
        }
    }

    private static double[][] Matrix(int actions, int hands)
        => Enumerable.Range(0, actions).Select(_ => new double[hands]).ToArray();

    // Only visit data that survives two consecutive player traversals.
    // Shared river Play and all Value arrays are overwritten before use.
    internal void VisitTrainingRows(Action<double[]> visit)
    {
        if (!sharedPlay) foreach (var row in Play) visit(row);
        foreach (var row in regret) visit(row);
        foreach (var row in sum) visit(row);
        visit(total);
    }

    // A new public flop is an independent game. Reuse the traversal buffers.
    public void Restart()
    {
        Array.Clear(total);
        for (int a = 0; a < Count; ++a)
        {
            Array.Clear(regret[a]);
            Array.Clear(sum[a]);
            Array.Fill(Play[a], 1d / Count);
        }
    }

    // Regret matching+ and linear averaging, used on alternating player traversals.
    public void Update(double[] reach, double[] expected, double weight)
    {
        for (int i = 0; i < expected.Length; i++)
        {
            double scale = weight * reach[i], positive = 0;
            for (int a = 0; a < Count; a++)
            {
                sum[a][i] += scale * Play[a][i];
                double r = Math.Max(0, regret[a][i] + (Value[a][i] - expected[i]));
                regret[a][i] = r;
                positive += r;
            }
            total[i] += scale;
            if (positive > 0)
            {
                double inv = 1.0 / positive;
                for (int a = 0; a < Count; a++) Play[a][i] = regret[a][i] * inv;
            }
            else
                for (int a = 0; a < Count; a++) Play[a][i] = 1.0 / Count;
        }
    }

    public double[][] Average()
    {
        var result = Matrix(Count, total.Length);
        CopyAverageTo(result);
        return result;
    }

    public void CopyAverageTo(double[][] result)
    {
        for (int a = 0; a < Count; ++a)
        for (int i = 0; i < total.Length; ++i)
            result[a][i] = total[i] > 0 ? sum[a][i] / total[i] : Play[a][i];
    }

    public void SetPlay(double[][] values)
    {
        for (int a = 0; a < Count; a++) values[a].CopyTo(Play[a], 0);
    }

    // The best-response traversal has already backed up every action once.
    // Snapshot it before the average-policy traversal reuses Value. Both use
    // the same opponents' reach and the same sunk chips at this decision.
    public void CaptureBest() => BestContinuation = Array.ConvertAll(Value, v => (double[])v.Clone());

    public void Normalize(int hand, double mass, double paid, double blind, bool canFold)
    {
        for (int a = 0; a < Count; ++a)
        {
            bool zero = (canFold && a == 0) || mass <= 0;
            Value[a][hand] = zero ? 0 : Value[a][hand] / mass + paid - blind;
            BestContinuation[a][hand] = zero ? 0 : BestContinuation[a][hand] / mass + paid - blind;
        }
    }

    // DCFR (Brown & Sandholm): positive regret exponent 1.5, negative
    // exponent 0, quadratic averaging. Used in the three-player preflop
    // game and in the deeper heads-up tree with a turn.
    // Summing individual river payoffs or integrating them first can
    // create a ~1e-15 positive regret for an exactly tied option. In
    // paired horizon runs, prevent it from taking 100% of the play.
    private const double TieThreshold = 1e-12;
    public void DiscountedUpdate(double[] reach, double[] expected, int step, double[]? prior = null, bool stableTies = false)
    {
        double t = step, power = t * Math.Sqrt(t);
        double discount = power / (power + 1);
        if (prior == null && Vector512.IsHardwareAccelerated && (total.Length & 7) == 0)
        {
            UpdateEight(reach, expected, t * t, Vector512.Create(discount), stableTies);
            return;
        }
        for (int i = 0; i < total.Length; ++i)
        {
            double scale = t * t * reach[i], positive = 0;
            total[i] += scale;
            for (int a = 0; a < Count; ++a)
            {
                sum[a][i] += scale * Play[a][i];
                double delta = Value[a][i] - expected[i];
                if (stableTies && Math.Abs(delta) <= TieThreshold * Math.Max(1, Math.Abs(expected[i]))) delta = 0;
                double r = regret[a][i] + delta * (prior?[i] ?? 1);
                regret[a][i] = r * (r > 0 ? discount : .5);
                positive += Math.Max(0, regret[a][i]);
            }
            double inv = positive > 0 ? 1 / positive : 0;
            for (int a = 0; a < Count; ++a)
                Play[a][i] = positive > 0 ? Math.Max(0, regret[a][i]) * inv : 1.0 / Count;
        }
    }

    // Process independent hands together. Regret signs and the action
    // summation order match the generic update, including all-zero regrets.
    private void UpdateEight(double[] reach, double[] expected, double squaredStep, Vector512<double> discount, bool stableTies)
    {
        var half = Vector512.Create(.5);
        var weight = Vector512.Create(squaredStep);
        var uniform = Vector512.Create(1d / Count);
        var zero = Vector512<double>.Zero;
        for (int i = 0; i < total.Length; i += 8)
        {
            var scale = weight * Vector512.LoadUnsafe(ref reach[i]);
            var baseline = Vector512.LoadUnsafe(ref expected[i]);
            (Vector512.LoadUnsafe(ref total[i]) + scale).StoreUnsafe(ref total[i]);
            var positive = zero;
            for (int a = 0; a < Count; a++)
            {
                ref double s = ref sum[a][i];
                (Vector512.LoadUnsafe(ref s) + scale * Vector512.LoadUnsafe(ref Play[a][i])).StoreUnsafe(ref s);
                ref double old = ref regret[a][i];
                var delta = Vector512.LoadUnsafe(ref Value[a][i]) - baseline;
                if (stableTies)
                {
                    var threshold = Vector512.Max(Vector512<double>.One, Vector512.Abs(baseline)) * TieThreshold;
                    delta = Vector512.ConditionalSelect(Vector512.LessThanOrEqual(Vector512.Abs(delta), threshold), zero, delta);
                }
                var r = Vector512.LoadUnsafe(ref old) + delta;
                var mask = Vector512.GreaterThan(r, zero);
                r *= Vector512.ConditionalSelect(mask, discount, half);
                r.StoreUnsafe(ref old);
                positive += Vector512.ConditionalSelect(mask, r, zero);
            }
            // Scratch play will be restored before it is used again.
            if (sharedPlay) continue;
            var any = Vector512.GreaterThan(positive, zero);
            var inv = Vector512<double>.One / Vector512.ConditionalSelect(any, positive, Vector512<double>.One);
            for (int a = 0; a < Count; a++)
            {
                var p = Vector512.Max(zero, Vector512.LoadUnsafe(ref regret[a][i])) * inv;
                Vector512.ConditionalSelect(any, p, uniform).StoreUnsafe(ref Play[a][i]);
            }
        }
    }
}

internal static class Maths
{
    public static readonly double[] One = Enumerable.Repeat(1d, Classes).ToArray();
    public static double Mean(double[] values)
    {
        double s = 0;
        for (int i = 0; i < Classes; ++i) s += Combos(i) * values[i];
        return s / Pairs;
    }

    public static void Product(double[] m, double[] x, double[] output) => Product(m, x, output, x.Length);

    internal static bool UsesColumns(int n) => n >= 128 && (n & 7) == 0 &&
        Vector512.IsHardwareAccelerated && Vector<double>.Count == 4;

    // At a late river decision only a fraction of the opponent states can
    // still reach the node. Accumulate just those columns. Keep eight partial
    // sums per output so skipping zero reach never reorders nonzero products.
    internal static void ChanceProduct(double[] rows, double[] columns, double[] x, double[] output, int n, int rowBase = 0)
    {
        int count = 0;
        for (int k = 0; k < x.Length; ++k) count += x[k] != 0 ? 1 : 0;
        if (count == 0) { Array.Clear(output); return; }
        if (count * 2 > x.Length) { Product(rows, x, output, n, rowBase); return; }
        Span<double> sums = stackalloc double[8 * n];
        ref var start = ref System.Runtime.InteropServices.MemoryMarshal.GetReference(sums);
        for (int block = 0; block < x.Length; block += n)
        {
            sums.Clear();
            for (int j = 0; j < n; ++j)
            {
                double w = x[block + j];
                if (w == 0) continue;
                var factor = Vector512.Create(w);
                ref var dest = ref sums[(j & 7) * n];
                ref var src = ref columns[(rowBase + block + j) * n];
                for (nuint i = 0; i < (uint)n; i += 8)
                    (Vector512.LoadUnsafe(ref dest, i) + factor * Vector512.LoadUnsafe(ref src, i)).StoreUnsafe(ref dest, i);
            }
            for (int i = 0; i < n; i += 8)
            {
                var a = Vector512.LoadUnsafe(ref start, (nuint)i) + Vector512.LoadUnsafe(ref start, (nuint)(i + 4*n));
                var b = Vector512.LoadUnsafe(ref start, (nuint)(i + n)) + Vector512.LoadUnsafe(ref start, (nuint)(i + 5*n));
                var c = Vector512.LoadUnsafe(ref start, (nuint)(i + 2*n)) + Vector512.LoadUnsafe(ref start, (nuint)(i + 6*n));
                var d = Vector512.LoadUnsafe(ref start, (nuint)(i + 3*n)) + Vector512.LoadUnsafe(ref start, (nuint)(i + 7*n));
                ((a + b) + (c + d)).StoreUnsafe(ref output[block + i]);
            }
        }
    }

    // One matrix per shared public observation. The actor and opponent vectors
    // concatenate the private states of those blocks in the same order.
    public static void Product(double[] m, double[] x, double[] output, int n, int rowBase = 0)
    {
        if (Vector512.IsHardwareAccelerated && Vector<double>.Count == 4 && (n & 7) == 0)
        {
            // One load for the two 256-bit accumulators in Dot. Keep exactly
            // the same addition order, including the final horizontal sum.
            for (int block = 0; block < x.Length; block += n)
            for (int i = block; i < block + n; ++i)
            {
                var sum = Vector512<double>.Zero;
                for (int j = 0; j < n; j += 8)
                    sum += Vector512.LoadUnsafe(ref m[(rowBase + i) * n + j]) * Vector512.LoadUnsafe(ref x[block + j]);
                output[i] = Vector.Sum((sum.GetLower() + sum.GetUpper()).AsVector());
            }
            return;
        }
        for (int block = 0; block < x.Length; block += n)
        for (int i = block; i < block + n; ++i) output[i] = Dot(m, (rowBase + i) * n, x, block, n);
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static double Dot(double[] m, int start, double[] x, int block, int n)
    {
        int i = 0, w = Vector<double>.Count;
        var s = Vector<double>.Zero;
        var t = Vector<double>.Zero;
        for (; i <= n - 2 * w; i += 2 * w)
        {
            s += new Vector<double>(m, start + i) * new Vector<double>(x, block + i);
            t += new Vector<double>(m, start + i + w) * new Vector<double>(x, block + i + w);
        }
        double result = Vector.Sum(s + t);
        for (; i < n; ++i) result += m[start + i] * x[block + i];
        return result;
    }
}

// The ante is already in the middle. Stack always denotes chips available for betting, including live blinds.
public sealed record Rules(double Stack, double Rake = 0, double Cap = 0, double Dead = 0)
{
    public double Fee(double matchedPot) => Math.Min(Cap, matchedPot * Rake);

    public void Check(bool postflop = false)
    {
        if (!(Stack > (postflop ? 0 : 1) && Stack <= 1000 && Rake is >= 0 and < 1 && Cap is >= 0 and <= 1000 && Dead is >= 0 and <= 100))
            throw new ArgumentException("Invalid stack, rake, cap or dead money.");
    }
}
