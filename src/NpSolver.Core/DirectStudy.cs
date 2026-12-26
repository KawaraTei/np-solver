namespace NpSolver;
using static Cards;

public sealed record RaiseLine(double ThreeBet, double[] FourBets);

// A two-player subgame, starting just after a fixed opening. The usual
// blind contributions remain in the pot. Other seats take no decisions.
// Swapping postflop position is a counterfactual, not a legal seat change.
public sealed record DirectStudy(Seat Defender, double[] Opening, RaiseLine[] Lines,
    bool Flat = true, bool SwapPosition = false)
{
    public static (double Three, double Four) Baseline(Sizing sizes, Seat opener, Seat defender, int stack)
    {
        double open = sizes.Opens[(int)opener];
        double mult = defender.IsIpTo(opener) ? sizes.ThreeIp : defender == Seat.SB ? sizes.ThreeSb : sizes.ThreeBb;
        double three = sizes.Reraise(stack, opener, defender, 2, open, mult, 2 * open - 1);
        double four = sizes.Reraise(stack, opener, defender, 3, three,
            opener.IsIpTo(defender) ? sizes.FourIp : sizes.FourOop, 2 * three - open);
        return (three, four);
    }

    public void Check(double stack, Seat opener, double open)
    {
        if (Defender <= opener || Defender > Seat.BB ||
            Opening.Length != Classes || Opening.Any(p => !(p is >= 0 and <= 1)) || !Opening.Any(p => p > 0))
            throw new ArgumentException("Invalid defender or opening range.");
        if (Lines.Length is < 1 or > 12 || Lines.DistinctBy(x => x.ThreeBet).Count() != Lines.Length)
            throw new ArgumentException("Choose 1–12 different 3-bet totals.");
        foreach (var line in Lines)
            if (!(line.ThreeBet >= 2 * open - 1 && line.ThreeBet < stack) ||
                line.FourBets.Length is < 1 or > 10 || line.FourBets.Distinct().Count() != line.FourBets.Length ||
                line.FourBets.Any(f => !(f + 1e-10 >= 2 * line.ThreeBet - open && f < stack)))
                throw new ArgumentException("Use legal 3-bet and 4-bet totals below the stack. Jam is always separate.");
    }

    internal double[] Amounts(int level, double facing) => level switch
    {
        2 => Lines.Select(l => l.ThreeBet).ToArray(),
        3 => Lines.Single(l => l.ThreeBet == facing).FourBets,
        _ => throw new ArgumentException("Only direct 3-bets and 4-bets.")
    };

    public static double Value(Spot n)
    {
        double value = 0, weight = 0;
        for (int h = 0; h < Classes; ++h)
        {
            double w = n.Reach[h] * Combos(h);
            weight += w;
            for (int a = 0; a < n.Mix.Length; ++a) value += w * n.Mix[a][h] * n.Ev[a][h];
        }
        return weight > 0 ? value / weight : 0;
    }

    public static (double Defender, double Opener, double Rake) Values(Result result)
    {
        var root = result.Spots[0];
        var n = result.Spots[1];
        if (root.Level != 1 || n.Level != 2 || n.Choices[0].Move != Move.Fold ||
            root.Choices[1].Next != n.Id || !(result.OpenRate > 0))
            throw new ArgumentException("Expected a direct game.");
        // Both values start at the same decision, *after* the open has
        // gone in. Include folds. The sum is the pot less expected rake.
        double defender = Value(n);
        double opener = Value(root) / result.OpenRate + n.Facing - root.Paid;
        return (defender, opener, n.Pot - defender - opener);
    }
}
