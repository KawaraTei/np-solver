"""Fixed, nested flop panels for the 100bb BTN vs BB 3-bet study."""
from collections import Counter, defaultdict
from pathlib import Path
import argparse
import hashlib
import shutil

from feedback_data import read, save


def rank(b):
    return ''.join(c[0] for c in b['cards'])


def key(text):
    return hashlib.sha256(('nl50-3bp-133-' + text).encode()).digest()


def layout(census, seed):
    # Seal the rank split before looking at any EV. No rainbow / two-tone
    # variants of the same rank triple can leak between training and test.
    original = seed['boards']
    by_rank = defaultdict(list)
    for b in census['boards']:
        by_rank[rank(b)].append({k: b[k] for k in ('id', 'cards', 'type', 'count')})
    types = [t['type'] for t in seed['types']]
    orbits = {t['type']: t['orbits'] for t in seed['types']}
    assert len(original) == 32 and len(set(map(rank, original))) == 32
    assigned = {rank(b): i // 16 for i, b in enumerate(original)}
    counts = [Counter() for _ in range(3)]
    for r, i in assigned.items():
        counts[i].update(b['type'] for b in by_rank[r])
    for r in sorted(by_rank, key=lambda r: (-len(by_rank[r]), key(r))):
        if r in assigned:
            continue
        delta = Counter(b['type'] for b in by_rank[r])
        i = min(range(3), key=lambda p: (sum(n*counts[p][t]/orbits[t] for t,n in delta.items()),
                                         key(r + str(p))))
        assigned[r] = i
        counts[i].update(delta)
    cap = {t: min(c[t] for c in counts) for t in types}
    assert min(cap.values()) > 0 and sum(cap.values()) >= 256
    # Same allocations in each panel. Start with one per stratum, then
    # allocate in proportion to the number of physical boards. No resampling.
    order = list(types)
    used = Counter(order)
    physical = {t['type']: t['count'] for t in seed['types']}
    for _ in range(256 - len(types)):
        nxt = max((t for t in types if used[t] < cap[t]), key=lambda t: physical[t] / (1+used[t]))
        order.append(nxt)
        used[nxt] += 1
    priority = {b['id'] for b in original}
    panels = []
    for i in range(3):
        pool = defaultdict(list)
        for r, group in by_rank.items():
            if assigned[r] == i:
                for b in group:
                    pool[b['type']].append(b)
        chosen = []
        seen = set()
        for t in order:
            b = min(pool[t], key=lambda b: (b['id'] not in priority, rank(b) in seen, key(b['id'])))
            pool[t].remove(b)
            chosen.append(b)
            seen.add(rank(b))
        tail = sorted([b for g in pool.values() for b in g], key=lambda b: key(b['id']))
        panels.append(chosen + tail)
    # First 32 boards are already priced. Interleave new boards so each
    # checkpoint contains a complete A/B pair, then solve the held-out group.
    order = []
    for a,b in ((0,16),(16,32),(32,64),(64,128),(128,256)):
        for panel in panels[:2]:
            order.extend(panel[a:b])
    order += panels[2] + panels[0][256:] + panels[1][256:]
    assert order[:32] == original
    assert len(order) == len({b['id'] for b in order}) == 1755
    assert sum(b['count'] for b in order) == 22100
    return order, {k: [b['id'] for b in panel] for k, panel in zip('ABV', panels)}


def setup(census, previous, root):
    plan = read(previous / 'plan.json')
    full = read(census / 'plan.json')
    assert full['source'] == plan['source'] and full['types'] == plan['types']
    order, panels = layout(full, plan)
    dest = root / 'pf'
    dest.mkdir(parents=True, exist_ok=True)
    for file in [*list((previous / 'pf').glob('*.prices.json.gz')), previous / 'pf/three-reference.json']:
        if not (dest / file.name).exists():
            shutil.copyfile(file, dest / file.name)
    # Two examples per texture from reserved ranks, selected without
    # reference to any value, paired against the original 32 deep boards.
    by_id = {b['id']:b for b in order}
    unseen = [by_id[k] for k in panels['V']]
    river = []
    for _ in range(2):
        for t in plan['types']:
            chosen = next(b for b in unseen if b['type'] == t['type'] and
                          rank(b) not in set(map(rank,river)))
            river.append(chosen)
    for name, value in [('plan',dict(plan, boards=order)), ('panels',panels),
                        ('deep',dict(plan,boards=river))]:
        path = root / (name + '.json')
        if path.exists() and read(path) != value:
            raise ValueError(f'Use a new experiment directory for a different {name}.')
        save(path, value)
    print('Full census',len(order),'panels', {k:len(v) for k,v in panels.items()})
    print('Draws to 256',Counter(b['type'] for b in order[:512]))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ('census', 'previous', 'root'):
        p.add_argument(arg, type=Path)
    a = p.parse_args()
    setup(a.census, a.previous, a.root)
