namespace NpSolver;

using static Cards;
using static Maths;

// All vectors in this experiment are [BB, BTN], indexed by preflop class.
// Direct calls after BTN open / SB fold and after the BB 3-bet can be
// priced independently. Other calls retain the final blended prices.
public sealed partial class Squeeze
{
    public sealed record FrozenCalls(double[]?[][] Values);
    public sealed record SrpReference(double[][] Reach, double[][] Adjustment, double[][] Checkdown);
    public sealed record ProfileScore(double[] Value, double[] Gain, double[] BbCall, double[] BtnOpen,
        double[] BbThreeBet);

    public FrozenCalls FreezeCalls()
    {
        if (!finalized) throw new InvalidOperationException("Use a finished tree.");
        return new(calls.Select(c => c.Adjustment).ToArray());
    }

    public sealed class SrpStudy
    {
        private readonly Squeeze game;
        private readonly End leaf;
        private readonly int[] deals;
        private readonly double[][] reach;
        private readonly double[][] pay;
        private const int Size = Classes * Classes;
        private static int Index(int h, int v) => h * Classes + v;

        public SrpStudy(Squeeze fresh, FrozenCalls snapshot, double[][] ranges)
            : this(Restore(fresh, snapshot), ranges, false) { }

        private static Squeeze Restore(Squeeze fresh, FrozenCalls snapshot)
        {
            if (fresh.iterations != 0 || !fresh.SolveOpen || !fresh.seats.SequenceEqual([Seat.BTN, Seat.SB, Seat.BB])
                || snapshot.Values.Length != fresh.calls.Count)
                throw new ArgumentException("Expected the fresh joint BTN tree.");
            for (int i = 0; i < fresh.calls.Count; i++)
            {
                var e = fresh.calls[i];
                var source = snapshot.Values[i];
                if (source.Length != 3 || source.Any(p => p != null && p.Length != (e.Live == 7 ? Classes : Size)))
                    throw new InvalidDataException("Unexpected call prices.");
                // Do not mutate a shared snapshot when grading another profile.
                source.CopyTo(e.Adjustment, 0);
            }
            return fresh;
        }

        // A view onto a second leaf of the same game. Each view owns its
        // copied pair matrices, so changing one cannot reset the other.
        public SrpStudy ThreeBet(double[][] ranges) => new(game, ranges, true);

        private SrpStudy(Squeeze tree, double[][] ranges, bool threeBet)
        {
            if (tree.iterations != 0 || ranges.Length != 2 ||
                ranges.Any(r => r.Length != Classes || !r.All(x => x is >= 0 and <= 1) || r.Sum() == 0))
                throw new ArgumentException("Expected two hand ranges before training.");
            game = tree;
            var bb = game.nodes.Single(n => n.Id == game.ResponseId + "-f");
            var caller = threeBet ? bb.Edges.Single(e => e.Action.Move == Move.ThreeBet).Child! : bb;
            leaf = caller.Edges.Single(e => e.Action.Move == Move.Call).Leaf!;
            if (caller.Actor != (threeBet ? 0 : 2) || leaf.Live != 5 || bb.Actor != 2 || leaf.Adjustment[2] == null || leaf.Adjustment[0] == null)
                throw new InvalidDataException("Expected a priced BTN vs BB call.");
            pay = [leaf.Adjustment[2]!.ToArray(), leaf.Adjustment[0]!.ToArray()];
            leaf.Adjustment[2] = pay[0];
            leaf.Adjustment[0] = pay[1];
            deals = game.projection.Eq.Deals;
            reach = ranges;
        }

        // The BB may deviate with any hand, including those never raised in
        // training. Condition on BTN opening AND SB folding, not on BB raising.
        public (double[][] Conditional, double[][] Payoffs) ButtonResponse(Result profile)
        {
            var spots = profile.Spots.ToDictionary(s => s.Id);
            var first = spots[game.Id];
            var sb = spots[game.ResponseId];
            var bb = spots[game.ResponseId + "-f"];
            int raise = Array.FindIndex(bb.Choices, a => a.Move == Move.ThreeBet);
            var reply = spots[bb.Choices[raise].Next!];
            var open = new Range3();
            var fold = new Range3();
            open.Set(first.Mix[Array.FindIndex(first.Choices, a => a.Move == Move.Open)]);
            fold.Set(sb.Mix[Array.FindIndex(sb.Choices, a => a.Move == Move.Fold)]);
            var total = new double[Classes];
            game.projection.Probability(open, fold, total);
            var branch = game.nodes.Single(n => n.Id == reply.Id);
            var payoffs = new double[reply.Choices.Length][];
            var conditional = reply.Mix.Select((mix, a) =>
            {
                var playing = new Range3();
                playing.Set(mix, open);
                var p = new double[Classes];
                game.projection.Probability(playing, fold, p);
                var payoff = payoffs[a] = new double[Classes];
                var edge = branch.Edges[a];
                if (edge.Action.Move == Move.Call)
                {
                    var end = edge.Leaf!;
                    game.projection.Showdown(playing, fold, payoff, false,
                        end.Pot - game.rules.Fee(end.Pot), end.Paid[2] - bb.Paid, end.Adjustment[2]);
                    for (int h = 0; h < Classes; h++) payoff[h] = p[h] > 0 ? payoff[h] / p[h] : 0;
                }
                else if (edge.Action.Move == Move.Fold) Array.Fill(payoff, bb.Pot);
                else
                {
                    // The following BB decision measures EV from 13bb already
                    // committed. Restore the cost relative to the posted blind.
                    var next = spots[edge.Child!.Id];
                    for (int h = 0; h < Classes; h++)
                        payoff[h] = next.Mix.Select((row,k) => row[h] * next.Ev[k][h]).Sum() - next.Paid + bb.Paid;
                }
                for (int h = 0; h < Classes; h++) p[h] /= total[h];
                return p;
            }).ToArray();
            if (Enumerable.Range(0,Classes).Any(h => !(Math.Abs(conditional.Sum(p => p[h]) - 1) < 1e-9)))
                throw new InvalidDataException("Response mass mismatch.");
            for (int h = 0; h < Classes; ++h)
            {
                double price = conditional.Select((p,a) => p[h]*payoffs[a][h]).Sum();
                if (!(Math.Abs(price - bb.Ev[raise][h]) < 1e-7))
                    throw new InvalidDataException($"3-bet EV mismatch for {Names[h]}: {price} vs {bb.Ev[raise][h]}");
            }
            for (int a = 0; a < conditional.Length; ++a)
            {
                double frequency = Mean(conditional[a].Select((x,h) => x*bb.Reach[h]*bb.Mix[raise][h]).ToArray())
                    / Mean(reply.Reach);
                if (!(Math.Abs(frequency - Engine.Frequency(reply,a)) < 1e-8))
                    throw new InvalidDataException("Unconditional response frequency mismatch.");
            }
            return (conditional, payoffs);
        }

        // The board solver's two marginal ranges contain no SB cards.
        // Average using the very same deal law, then let the three-seat
        // traversal restore the folded seat's pair-dependent weights.
        private double[] Means(int seat, double[] matrix)
        {
            var values = new double[Classes];
            for (int h = 0; h < Classes; ++h)
            {
                double mass = 0, total = 0;
                for (int v = 0; v < Classes; ++v)
                {
                    double w = deals[Index(h,v)] * reach[1 - seat][v];
                    mass += w;
                    total += w * matrix[Index(v,h)];
                }
                if (mass <= 0) throw new InvalidDataException("No legal opponent.");
                values[h] = total / mass;
            }
            return values;
        }

        public SrpReference Reference()
        {
            var check = new double[Size];
            double prize = leaf.Pot - game.rules.Fee(leaf.Pot);
            for (int h = 0; h < Classes; ++h)
            for (int v = 0; v < Classes; ++v)
                check[Index(v,h)] = prize * game.projection.Eq.Share[Index(h,v)];
            return new(reach, [Means(0, pay[0]), Means(1, pay[1])], [Means(0, check), Means(1, check)]);
        }

        // Compare two price matrices under one and the same distribution of
        // the other player's hands. Comparing their own means would include
        // hand selection as well as the change in betting EV.
        public double[][] PricesAgainst(SrpStudy test) =>
            [test.Means(0, pay[0]), test.Means(1, pay[1])];

        // Control with the *same* 3-street betting tree and fixed ranges,
        // using only the coarser preflop chance model to play it.
        public sealed record AbstractPrice(double[][] Adjustment, double Gain);
        public AbstractPrice BucketPrice(Runouts data, int steps, BoardMenu? first = null, BoardMenu? later = null)
        {
            var eq = game.projection.Eq;
            double paid = leaf.Paid.Max(), pot = leaf.Pot, left = game.rules.Stack - paid;
            var prices = new CallPayoff(eq, game.rules, Seat.BTN, Seat.BB, pot - 2 * paid, paid);
            if ((first == null) != (later == null)) throw new ArgumentException("Supply both menus or neither.");
            double gain = Postflop.Reprice(data, eq, game.rules, pot, left, reach[0], reach[1], prices, 1,
                steps, comparison: first == null ? null : [first, later!, later!]);
            double[][] values = [new double[Size], new double[Size]];
            for (int s = 0; s < 2; ++s)
            {
                var matrix = prices.Matrix(s == 1);
                double cost = paid - (s == 0 ? Seat.BB : Seat.BTN).Blind();
                for (int h = 0; h < Classes; ++h)
                for (int v = 0; v < Classes; ++v)
                {
                    int i = Index(h,v);
                    values[s][Index(v,h)] = matrix[i] / eq.Given[i] + cost - eq.Share[i] * (pot - game.rules.Fee(pot));
                }
            }
            return new([Means(0, values[0]), Means(1, values[1])], gain);
        }

        // The board studies identify two marginal values per hand, not
        // 169 x 169 independent matchups. Keep the old matchup structure.
        // First fit a common shift to extra rake, bounded for every pair.
        // Then alternate weighted row and column corrections, transferring
        // the same amount between players so that the pair sum cannot drift.
        public void Calibrate(double[][] target)
        {
            if (game.iterations != 0 || target.Length != 2 ||
                target.Any(r => r.Length != Classes || !r.All(double.IsFinite)))
                throw new ArgumentException("Expected two vectors of values relative to checking down.");
            var weight = new double[Size];
            var total = new double[Size];
            double min = game.rules.Fee(leaf.Pot) - game.rules.Cap;
            double wanted = 0, mass = 0;
            for (int h = 0; h < Classes; ++h)
            for (int v = 0; v < Classes; ++v)
            {
                int i = Index(h,v);
                weight[i] = deals[i] * reach[0][h] * reach[1][v];
                total[i] = pay[0][Index(v,h)] + pay[1][i];
                wanted += weight[i] * (target[0][h] + target[1][v]);
                mass += weight[i];
            }
            if (!(mass > 0 && wanted / mass >= min - 1e-9 && wanted / mass <= 1e-9))
                throw new InvalidDataException("Inconsistent mean rake.");
            double lo = min - total.Max(), hi = -total.Min();
            for (int j = 0; j < 55; ++j)
            {
                double mid = (lo + hi) / 2, sum = 0;
                for (int i = 0; i < Size; ++i)
                    sum += weight[i] * Math.Clamp(total[i] + mid, min, 0);
                if (sum < wanted) lo = mid;
                else hi = mid;
            }
            for (int h = 0; h < Classes; ++h)
            for (int v = 0; v < Classes; ++v)
            {
                int i = Index(h,v);
                double change = .5 * (Math.Clamp(total[i] + hi, min, 0) - total[i]);
                pay[0][Index(v,h)] += change;
                pay[1][i] += change;
            }
            for (int step = 0; step < 32; ++step)
            {
                double error = 0;
                for (int s = 0; s < 2; ++s)
                {
                    var mean = Means(s, pay[s]);
                    for (int h = 0; h < Classes; ++h)
                    {
                        double d = target[s][h] - mean[h];
                        error = Math.Max(error, Math.Abs(d));
                        for (int v = 0; v < Classes; ++v)
                        {
                            pay[s][Index(v,h)] += d;
                            pay[1-s][Index(h,v)] -= d;
                        }
                    }
                }
                if (error < 1e-10) return;
            }
            throw new InvalidDataException("Failed to match continuation values.");
        }

        public sealed record BbLock(string Hand, Move Action);

        public Result Solve(int iterations, CancellationToken cancel, BbLock? locked = null)
        {
            if (locked == null)
            {
                game.Train(iterations, cancel);
                return game.Finish();
            }
            int hand = Array.IndexOf(Names, locked.Hand);
            var bb = game.nodes.Single(n => n.Id == game.ResponseId + "-f");
            int choice = Array.FindIndex(bb.Edges, e => e.Action.Move == locked.Action);
            if (hand < 0 || choice < 0 || bb.Actor != 2 || locked.Action is not (Move.Call or Move.ThreeBet))
                throw new ArgumentException("Expected a BB hand and Call or ThreeBet against the BTN open.");
            // BB is traversed last. At its only visit to this node as hero,
            // the average accumulates the forced policy before regrets update.
            // Re-apply it before BTN sees the next iteration. Finish still
            // computes the unrestricted best response, including the lock.
            for (int i = 0; i < iterations; i++)
            {
                for (int a = 0; a < bb.Edges.Length; a++)
                    bb.Policy.Play[a][hand] = a == choice ? 1 : 0;
                game.Train(1, cancel);
            }
            var result = game.Finish();
            if (bb.Policy.Play[choice][hand] != 1)
                throw new InvalidOperationException("BB lock not preserved in the average.");
            return result;
        }

        // Grade fixed preflop policies (possibly from different games) on
        // an independently priced tree. Gains are per BTN first-in decision.
        public ProfileScore Score(Result btn, Result sb, Result bb)
        {
            if (game.iterations != 0) throw new InvalidOperationException("Use a separate scoring tree.");
            Result[] profile = [btn,sb,bb];
            for (int i = 0; i < game.nodes.Count; ++i)
            {
                var n = game.nodes[i];
                var spot = profile[n.Actor].Spots[i];
                if (spot.Id != n.Id || !spot.Choices.SequenceEqual(n.Edges.Select(e => e.Action)))
                    throw new InvalidDataException("Profile has different actions.");
                n.Policy.SetPlay(spot.Mix);
            }
            var values = new double[3];
            var gains = new double[3];
            for (int s = 0; s < 3; ++s)
            {
                game.Visit(game.root, s, Pass.Best, game.output);
                double best = Mean(game.output);
                foreach (var node in game.nodes)
                    if (node.Actor == s) node.Policy.CaptureBest();
                game.Visit(game.root, s, Pass.Report, game.output);
                values[s] = Mean(game.output);
                gains[s] = best - values[s];
                if (!(gains[s] >= -1e-8)) throw new InvalidOperationException("Invalid preflop gain.");
            }
            var response = game.nodes.Single(n => n.Id == game.ResponseId + "-f");
            int call = Array.FindIndex(response.Edges, e => e.Action.Move == Move.Call);
            int raise = Array.FindIndex(response.Edges, e => e.Action.Move == Move.ThreeBet);
            return new(values, gains, response.Policy.Value[call].ToArray(), game.root.Policy.Value[1].ToArray(),
                response.Policy.Value[raise].ToArray());
        }
    }
}

internal sealed partial class Postflop
{
    // Delegate centiblind rounding, max raises, and stack limits to the
    // physical board solver rather than duplicating the size calculation.
    private Node MatchedTree(BoardMenu[] menus)
    {
        if (menus.Length != chance.Streets.Length)
            throw new ArgumentException("The comparison needs the same streets on both sides.");
        int starting = (int)Math.Round(stack * 100), chips = (int)Math.Round(pot * 100);
        Node Start(int street, int paid)
        {
            var round = new BettingRound(chips + 2 * paid, starting - paid, menus[street], street == 0);
            bool last = street == menus.Length - 1;
            Node Convert(int id)
            {
                var node = round.Nodes[id];
                var edges = node.Edges.Select(e =>
                {
                    if (e.Child.HasValue) return new Edge(Convert(e.Child.Value));
                    int total = paid + e.To;
                    if (e.Move == "Fold") return new Edge(null, node.Actor, total / 100d);
                    if (last || total == starting) return new Edge(null, -1, total / 100d);
                    return new Edge(Start(street + 1, total));
                }).ToArray();
                var result = new Node(node.Actor, street, chance.Streets[street].Count,
                    last ? 0 : chance.Streets[street+1].Count, edges);
                nodes.Add(result);
                return result;
            }
            return Convert(0);
        }
        return Start(0,0);
    }
}
