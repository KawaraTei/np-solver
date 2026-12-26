using NpSolver;
using static Check;
using static NpSolver.Cards;

static class SizeChecks
{
    public static void Run(Equity eq, string file)
    {
        var data = Runouts.Load(file, eq);
        var sizes = new Sizing([2, 2, 2.3, 2.5, 3], 3.2, 4.2, 4.4, 2.25, 2.5, 4,
            new DirectSizes(100, [new(Seat.BTN, Seat.BB, 13, 27)]));
        That(DirectStudy.Baseline(sizes, Seat.BTN, Seat.BB, 100) == (13, 27), "existing direct sizes");
        double[] range = Enumerable.Range(0, Classes).Select(i => (i % 9) / 8.0).ToArray();
        var study = new DirectStudy(Seat.BTN, range, [new(7.5, [12.7, 19]), new(13.5, [27, 33])]);
        try
        {
            (study with { Lines = [new(7.5, [12.6])] }).Check(100, Seat.CO, 2.3);
            throw new InvalidOperationException("Accepted too small a 4-bet");
        }
        catch (ArgumentException) { }

        foreach (var game in new[] { study, study with { Defender = Seat.SB, SwapPosition = true },
                                     study with { Defender = Seat.BB, Lines = [new(13.5, [27])] } })
        {
            var result = Engine.Solve(eq, new Rules(100), sizes, Seat.CO, data,
                new(80, 8, 2, .6), 1, study: game);
            var n = result.Spots[1];
            That(result.Spots[0].Mix[1].SequenceEqual(range), "opening range changed");
            That(n.Actor == game.Defender && n.Choices[0].Next == null, "heads-up fold ends hand");
            That(n.Choices.Count(c => c.Move == Move.ThreeBet) == game.Lines.Length, "3-bet count");
            var nodes = result.Spots.ToDictionary(s => s.Id);
            foreach (var choice in n.Choices.Where(c => c.Move == Move.ThreeBet))
            {
                var next = nodes[choice.Next!];
                var line = game.Lines.Single(l => l.ThreeBet == choice.To);
                That(next.Choices.Where(c => c.Move == Move.FourBet).Select(c => c.To)
                    .SequenceEqual(line.FourBets), "4-bet totals");
                That(next.Choices.Count(c => c.Move == Move.Jam) == 1, "one all-in");
            }
            var (defender, opener, rake) = game.Values(result);
            Near(rake ?? double.NaN, 0, 1e-9, "joint profit before rake");
            Near(defender + opener, 3.8, 1e-9, "dead chips and blinds");
            Near(Maths.Mean(n.Reach), Maths.Mean(range), 1e-9, "conditioning on open");
            That(result.Gain >= -1e-9 && result.Gain < .1, "local gain");
        }
        Console.WriteLine("Direct size menus and payoff checks passed.");
    }
}
