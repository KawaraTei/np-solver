using System.Runtime.InteropServices;
using System.Text.Json;
using NpSolver;

internal static partial class Batch
{
    private sealed record RaisedRanges(string Source, string Opening, string[] Hands,
        double Pot, double Stack, double Rake, double Cap, double[][] Raw);

    // Only two 169-vectors are needed from each original preflop library.
    // Export before any board-specific cutoff, retaining the source digest.
    public static void RaisedRangesFile(string file, string library, string output)
    {
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(file), Json)!;
        if (book.PotKind != FlopPot.SingleRaised)
            throw new ArgumentException("Expected a single-raised pot.");
        var data = Path.Combine(library, "data");
        var index = JsonSerializer.Deserialize<IndexFile>(File.ReadAllBytes(Path.Combine(data, "index.json")), Json)!;
        var (start, source) = StartBoard(book, index, data, experiment: true);
        var raw = Array.ConvertAll(start.Ranges, row => Cards.All.GroupBy(h => h.Id)
            .OrderBy(g => g.Key).Select(g => g.Select(h => row[BoardCards.ComboId(h)]).Distinct().Single()).ToArray());
        var snapshot = new RaisedRanges(source, book.Opening, Cards.Names, start.Pot, start.Stack, index.Rake, index.Cap, raw);
        File.WriteAllBytes(output, JsonSerializer.SerializeToUtf8Bytes(snapshot, Json));
    }

    private static (BoardMenu One, BoardMenu Three, BoardMenu Late) RaisedMenus(Book book)
    {
        bool threeBet = book.PotKind == FlopPot.ThreeBet;
        if ((!threeBet && book.PotKind != FlopPot.SingleRaised) || book.Menu.Flop != null ||
            !book.Menu.Bets.SequenceEqual([33,75,125]) || !book.Menu.RaisePot.SequenceEqual([50,100]))
            throw new ArgumentException("Expected the NL50 SRP or 3-bet comparison menu.");
        var (three, later, _) = ComparisonMenus(book, true);
        int[] small = [book.Menu.Bets[0]];
        var one = three with { Flop = new(threeBet ? small : [], small, false) };
        return (one, three, later with { RaisePot = [book.Menu.RaisePot[0]] });
    }

    // GPU experiments consume the same chip rounding, legal actions, hole card
    // order, range cutoff and exact seven-card evaluator as BoardGame. No
    // selected turn, river or historical policy is part of this input.
    public static void RaisedInput(string file, string snapshot, string id, string output, string? reference, int steps,
        bool exportPolicy)
    {
        var book = JsonSerializer.Deserialize<Book>(File.ReadAllBytes(file), Json)!;
        var (one, three, late) = RaisedMenus(book);
        var board = book.Boards.Single(b => b.Id == id).Cards[..3];
        var input = JsonSerializer.Deserialize<RaisedRanges>(File.ReadAllBytes(snapshot), Json)!;
        double expectedPot = (book.Opening, book.PotKind) switch
        {
            ("UTG.field", FlopPot.SingleRaised) => 4.5,
            ("BTN.SB.BB.joint", FlopPot.SingleRaised) => 5.5,
            ("BTN.SB.BB.joint", FlopPot.ThreeBet) => 26.5,
            _ => throw new InvalidDataException("Unsupported raised-pot opening.")
        };
        if (!input.Hands.SequenceEqual(Cards.Names) || input.Opening != book.Opening || input.Raw.Length != 2 ||
            input.Stack + (input.Pot - .5) / 2 != book.Stack || input.Pot != expectedPot)
            throw new InvalidDataException("Mismatched raised-pot ranges.");
        string source = input.Source;
        var start = new BoardPass(input.Pot, input.Stack, 1, Array.ConvertAll(input.Raw, BoardCards.Expand));
        var rules = new Rules(start.Stack, input.Rake, input.Cap);
        rules.Check(postflop: true);
        var horizon = new BoardHorizon(late, late);
        ulong mask = BoardCards.Mask(board);
        double cutoff = BoardCards.EffectiveCutoff(board, start.Ranges, book.Cutoff, book.MaxPairLoss);
        var ranges = Array.ConvertAll(start.Ranges, r => new BoardRange(r, mask, cutoff));
        var hands = Cards.All.Where(h => (h.Mask & mask) == 0).OrderBy(BoardCards.ComboId).ToArray();
        var deck = Enumerable.Range(0, 52).Where(c => (mask & (1UL << c)) == 0).ToArray();
        object Round(BoardMenu menu, int spent, int street)
        {
            int pot = (int)Math.Round(start.Pot * 100) + 2 * spent;
            int left = (int)Math.Round(start.Stack * 100) - spent;
            var graph = new BettingRound(pot, left, menu, street == 0);
            return new {
                spent, graph.Nodes, graph.Matched,
                next = street == 2 ? [] : graph.Matched.Select(m => Round(late, spent + m, street + 1)).ToArray()
            };
        }
        Directory.CreateDirectory(output);
        var metadata = new {
            id, source, board, start.Pot, start.Stack, rules.Rake, rules.Cap, cutoff, horizon,
            combos = Array.ConvertAll(hands, BoardCards.ComboId),
            seats = Array.ConvertAll(ranges, r => new {
                ids = Array.ConvertAll(r.Hands, BoardCards.ComboId),
                weights = r.Weights[..r.Hands.Length], r.Removed
            }),
            one = Round(one, 0, 0), three = Round(three, 0, 0)
        };
        File.WriteAllBytes(Path.Combine(output, "game.json"), JsonSerializer.SerializeToUtf8Bytes(metadata, Json));
        // Showdown is invariant to the order of the last two cards. Only
        // ranks are shared; all 49 * 48 histories have separate policies.
        using (var writer = File.Create(Path.Combine(output, "ranks.bin")))
        {
            var ranks = new int[hands.Length];
            for (int i = 0; i < deck.Length; ++i)
            for (int j = i + 1; j < deck.Length; ++j)
            {
                ulong visible = mask | (1UL << deck[i]) | (1UL << deck[j]);
                for (int k = 0; k < hands.Length; ++k)
                    ranks[k] = (hands[k].Mask & visible) == 0 ? HandRank.Evaluate(visible | hands[k].Mask) : -1;
                writer.Write(MemoryMarshal.AsBytes(ranks.AsSpan()));
            }
        }
        if (reference == null) return;
        var first = reference switch {
            "one" => one, "three" => three,
            _ => throw new ArgumentException("Choose one or three.")
        };
        var game = new BoardGame(board, start.Ranges, start.Pot, rules, first, cutoff, horizon);
        game.Train(steps);
        var result = game.Finish();
        var prices = game.PriceAllHands(result);
        if (exportPolicy)
        {
            using var stream = new FileStream(Path.Combine(output, "policy.bin"), FileMode.Create,
                FileAccess.Write, FileShare.None, 1024 * 1024);
            game.WriteAveragePolicy(stream);
        }
        File.WriteAllBytes(Path.Combine(output, "reference.json"),
            JsonSerializer.SerializeToUtf8Bytes(new { id, source, horizon, reference, result, prices }, Json));
    }
}
