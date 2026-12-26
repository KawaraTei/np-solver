using NpSolver;
using static NpSolver.Cards;
using static Check;

static class PushChecks
{
    public static void Run(Equity eq)
    {
        double last = 1;
        foreach (var rules in new[] { new Rules(5), new Rules(10), new Rules(20), new Rules(15, .05, 1, 1) })
        {
            var r = PushFold.Solve(eq, rules, 1500);
            double push = 0, calls = 0, sbGain = 0, bbGain = 0;
            for (int h = 0; h < Classes; ++h)
            {
                double evPush = 0, evCall = 0, facing = 0;
                double gross = rules.Dead + 2 * rules.Stack;
                double pot = gross - rules.Fee(gross);
                for (int v = 0; v < Classes; ++v)
                {
                    int k = h * Classes + v;
                    double p = (double)eq.Deals[k] / (Combos(h) * Remaining);
                    double equity = eq.Share[k];
                    evPush += p * ((1 - r.Call[v]) * (1.5 + rules.Dead) + r.Call[v] * (pot * equity - rules.Stack + .5));
                    evCall += p * r.Push[v] * (pot * equity - rules.Stack + 1);
                    facing += p * r.Push[v];
                }
                Near(r.PushEv[h], evPush, 1e-10, "Jam EV");
                Near(r.CallEv[h], evCall / facing, 1e-10, "Call EV");
                double weight = (double)Combos(h) / Pairs;
                push += weight * r.Push[h];
                calls += weight * facing * r.Call[h];
                sbGain += weight * (Math.Max(evPush, 0) - r.Push[h] * evPush);
                bbGain += weight * (Math.Max(evCall, 0) - r.Call[h] * evCall);
            }
            Near(r.SbNet + r.BbNet, rules.Dead - calls * rules.Fee(2 * rules.Stack + rules.Dead), 1e-10, "Net less rake");
            Near(r.SbGain, sbGain, 1e-10, "SB best response");
            Near(r.BbGain, bbGain, 1e-10, "BB best response");
            That(sbGain + bbGain < .0005, "Push/fold convergence");
            if (rules.Dead == 0) That(push < last, "Tighter for these deeper stacks");
            last = push;
            Console.WriteLine($"{rules.Stack}bb dead={rules.Dead} push={push:P3} call={calls / push:P3} sum of gains={sbGain + bbGain:F8}bb");
        }
    }
}
