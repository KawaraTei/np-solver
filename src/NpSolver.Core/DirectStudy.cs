using System.Text.Json.Serialization;
namespace NpSolver;
using static Cards;

public sealed record RaiseLine(double ThreeBet, double[] FourBets);

// A counterfactual control for the seats behind a direct responder.
// Jams are separate, and folds leave the later seats free to act.
public enum ForcedFolds { None, AfterCall, AfterThreeBet, Both }

// A menu for one seat's direct response to a fixed opening. The caller
// chooses whether later seats participate or leave their blinds behind.
// Swapping postflop position is a counterfactual, not a legal seat change.
public sealed record DirectStudy(Seat Defender, double[] Opening, RaiseLine[] Lines,
    bool Flat = true, bool SwapPosition = false)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public ForcedFolds ForceFolds { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? ColdFour { get; init; }

    internal bool NeedsLaterSeat => ForceFolds != ForcedFolds.None || ColdFour.HasValue;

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
        if (!Enum.IsDefined(ForceFolds) || NeedsLaterSeat && Defender == Seat.BB)
            throw new ArgumentException("A blind control needs at least one seat behind the responder.");
        if (ColdFour.HasValue && ForceFolds is ForcedFolds.Both or ForcedFolds.AfterThreeBet)
            throw new ArgumentException("Cold 4-bets are disabled by the forced folds.");
        if (Defender <= opener || Defender > Seat.BB ||
            Opening.Length != Classes || Opening.Any(p => !(p is >= 0 and <= 1)) || !Opening.Any(p => p > 0))
            throw new ArgumentException("Invalid defender or opening range.");
        if (Lines.Length is < 1 or > 12 || Lines.DistinctBy(x => x.ThreeBet).Count() != Lines.Length)
            throw new ArgumentException("Choose 1–12 different 3-bet totals.");
        foreach (var line in Lines)
            if (!(line.ThreeBet >= 2 * open - 1 && line.ThreeBet < stack) ||
                ColdFour is double cold && !(cold + 1e-10 >= 2 * line.ThreeBet - open && cold < stack) ||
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

    public Spot Decision(Result result)
    {
        var root = result.Spots[0];
        return result.Spots.Single(n => n.Id == root.Id + "-" + Defender && n.Actor == Defender && n.Level == 2);
    }

    internal double Delta(Result result, Result previous)
    {
        var response = Decision(result);
        var old = Decision(previous);
        double total = 0, diff = 0;
        for (int h = 0; h < Classes; ++h)
        {
            double w = Combos(h) * response.Reach[h];
            total += w;
            for (int a = 0; a < response.Choices.Length; ++a)
                diff += w * Math.Abs(response.Mix[a][h] - old.Mix[a][h]);
        }
        return total > 0 ? diff / (2 * total) : 0;
    }

    public (double Defender, double Opener, double? Rake) Values(Result result)
    {
        var root = result.Spots[0];
        var n = Decision(result);
        bool field = root.Id == Squeeze.OpeningField.Group(result.Opener);
        if (root.Level != 1 || n.Choices[0].Move != Move.Fold ||
            (!field && root.Choices[1].Next != n.Id) || !(result.OpenRate > 0))
            throw new ArgumentException("Expected a direct game.");
        // In HU both values start *after* the open and include folds.
        // In the field only the defender conditions on intervening folds;
        // other seats can win the pot. Do not infer rake from two payoffs.
        double defender = Value(n);
        double opener = Value(root) / result.OpenRate + n.Facing - root.Paid;
        return (defender, opener, field ? null : n.Pot - defender - opener);
    }
}
