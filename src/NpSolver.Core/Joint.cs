namespace NpSolver;

using static Cards;
using static Runouts;

// Condition the postflop chance model on *both* preflop ranges at a call.
// Preflop hands are forgotten after the call. The flop observation is retained on the river.
internal sealed class Joint
{
    public sealed class Street(int n)
    {
        public readonly double[][] Mass = [new double[n * n], new double[n * n]];
        public readonly double[][] Win = [new double[n * n], new double[n * n]];
    }

    public readonly Street Flop;
    public readonly Street River;
    public readonly int Flops;
    public readonly int States;

    public Joint(Runouts runouts, Equity eq, double[] oop, double[] ip, double[]? thirdFold = null)
    {
        Flops = runouts.Flops;
        States = runouts.States;
        Flop = new(Flops);
        River = new(States);
        var mass = River.Mass[0];
        var win = River.Win[0];
        double total = 0;
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            int k = h * Classes + v;
            double deals = eq.Deals[k] * (thirdFold?[k] ?? 1);
            double a = oop[h] * ip[v] * deals;
            double b = h == v ? 0 : oop[v] * ip[h] * deals;
            if (a + b == 0) continue;
            total += a + b;
            foreach (var p in runouts.Distributions[k])
            {
                int i = p.Index, j = i % States * States + i / States;
                double w = p.Win, l = p.Loss;
                mass[i] += a * (w + l);
                mass[j] += b * (w + l);
                win[i] += a * w;
                win[j] += b * l;
            }
        }
        if (!(total > 0)) throw new InvalidOperationException("Empty postflop ranges.");
        for (int x = 0; x < States; ++x)
        for (int y = 0; y < States; ++y)
        {
            int i = x * States + y, j = y * States + x;
            mass[i] /= total;
            win[i] /= total;
            River.Mass[1][j] = mass[i];
            River.Win[1][j] = mass[i] - win[i];
            int f = x / Rivers * Flops + y / Rivers, g = y / Rivers * Flops + x / Rivers;
            Flop.Mass[0][f] += mass[i];
            Flop.Win[0][f] += win[i];
            Flop.Mass[1][g] += mass[i];
            Flop.Win[1][g] += mass[i] - win[i];
        }
    }
}

// Once the two postflop strategies are fixed, the payoff is affine in showdown
// equity for each bucket pair: offset[player] + share[player] * showdown pot.
internal sealed class ReturnTable(int states)
{
    public readonly double[] Oop = new double[states * states];
    public readonly double[] Ip = new double[states * states];
    public readonly double[] Pot = new double[states * states];
    public readonly double[] Visits = new double[states * states];

    public void Apply(Runouts data, CallPayoff leaf, Equity eq, double blend)
    {
        for (int h = 0; h < Classes; ++h)
        for (int v = h; v < Classes; ++v)
        {
            double x = 0, y = 0, reverseX = 0, reverseY = 0;
            foreach (var p in data.Distributions[h * Classes + v])
            {
                int i = p.Index, j = i % states * states + i / states;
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
}
