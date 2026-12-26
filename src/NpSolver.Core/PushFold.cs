namespace NpSolver;

using static Cards;
using static Maths;

public sealed record PushFoldResult(double[] Push, double[] Call, double[] PushEv, double[] CallEv,
    double[] FacingJam, double SbGain, double BbGain, double SbNet, double BbNet);

public static class PushFold
{
    // Isolated SB vs BB benchmark. EV at a decision is relative to folding at that decision.
    public static PushFoldResult Solve(Equity eq, Rules rules, int iterations)
    {
        rules.Check();
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(iterations);
        double pot = rules.Dead + rules.Stack * 2;
        double won = pot - rules.Fee(pot);
        double steal = 1.5 + rules.Dead;
        var pushDelta = new double[eq.Share.Length];
        var callValue = new double[eq.Share.Length];
        for (int k = 0; k < eq.Share.Length; ++k)
        {
            double share = won * eq.Share[k];
            pushDelta[k] = eq.Given[k] * (share - (rules.Stack - 0.5) - steal);
            callValue[k] = eq.Given[k] * (share - (rules.Stack - 1));
        }
        var sb = new Strategy(2);
        var bb = new Strategy(2);
        var expected = new double[Classes];
        void Visit(Strategy actor, double[] matrix, double[] opponent, double offset, int t)
        {
            Product(matrix, opponent, actor.Value[1]);
            for (int h = 0; h < Classes; ++h)
            {
                actor.Value[1][h] += offset;
                expected[h] = actor.Play[1][h] * actor.Value[1][h];
            }
            if (t != 0) actor.Update(One, expected, t);
        }

        for (int t = 1; t <= iterations; ++t)
        {
            Visit(sb, pushDelta, bb.Play[1], steal, t);
            Visit(bb, callValue, sb.Play[1], 0, t);
        }
        sb.SetPlay(sb.Average());
        bb.SetPlay(bb.Average());
        var reach = new double[Classes];
        Product(eq.Given, sb.Play[1], reach);
        Visit(sb, pushDelta, bb.Play[1], steal, 0);
        double sbNet = Mean(expected) - 0.5;
        double sbGain = Mean(Array.ConvertAll(sb.Value[1], v => Math.Max(0, v))) - Mean(expected);
        Visit(bb, callValue, sb.Play[1], 0, 0);
        double bbGain = Mean(Array.ConvertAll(bb.Value[1], v => Math.Max(0, v))) - Mean(expected);
        double bbNet = Mean(expected) + steal * (1 - Mean(reach)) - 1;
        for (int h = 0; h < Classes; ++h)
            bb.Value[1][h] = reach[h] > 0 ? bb.Value[1][h] / reach[h] : 0;
        return new(sb.Play[1], bb.Play[1], sb.Value[1], bb.Value[1], reach, sbGain, bbGain, sbNet, bbNet);
    }
}
