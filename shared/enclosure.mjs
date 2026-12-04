// Search a closed pocket with stable opposing walls. Defenses may fill any
// liberty, connect chains, make eyes, capture an invading stone, or tenuki.
// A proof ends only on a clean capture of every defending stone together.
export function enclosedCaptures(board, adjacent, groups, safeEyePair, novelAttack, maxWork = 28000) {
  const proven = [];
  for (const defender of [1, 2]) {
    const explored = new Uint8Array(board.length);
    for (let start = 0; start < board.length; start++) {
      if (board[start] !== defender || explored[start]) continue;
      const cells = [start], empty = [], walls = new Set(), chains = new Set();
      explored[start] = 1;
      for (let i = 0; i < cells.length; i++) {
        const point = cells[i];
        if (board[point]) chains.add(groups[point]); else empty.push(point);
        for (const n of adjacent[point]) {
          if (board[n] === 3 - defender) walls.add(groups[n]);
          else if (!explored[n]) { explored[n] = 1; cells.push(n); }
        }
      }
      if (!walls.size || !empty.length || empty.length > 10 || chains.size + empty.length > 25) continue;
      if ([...chains].some(safeEyePair) || !empty.every(p => novelAttack(p, 3 - defender))) continue;
      const inPocket = new Set(empty);
      if ([...walls].some(w => !safeEyePair(w) && [...w.liberties].filter(p => !inPocket.has(p)).length <= empty.length)) continue;
      const emptyMask = (1 << empty.length) - 1, index = new Map(empty.map((p,i)=>[p,i]));
      let initial = 0, count = empty.length, rim = 0;
      for (const group of chains) {
        for (const p of group.stones) index.set(p, count);
        initial |= 1 << count++;
      }
      const edges = new Int32Array(count);
      for (const p of cells) {
        const i = index.get(p);
        for (const n of adjacent[p]) {
          const j = index.get(n);
          if (j === undefined) { if (!board[p]) rim |= 1 << i; }
          else if (j !== i) edges[i] |= 1 << j;
        }
      }
      const memo = new Map();
      function adjacentTo(mask) {
        let union = 0;
        while (mask) { const bit = mask & -mask; union |= edges[31 - Math.clz32(bit)]; mask ^= bit; }
        return union;
      }
      function captured(stones, free, stable = 0) {
        let alive = (adjacentTo(free) | stable) & stones, fringe = alive;
        while (fringe) { fringe = adjacentTo(fringe) & stones & ~alive; alive |= fringe; }
        return stones & ~alive;
      }
      function wins(attacks, defenses, attackerTurn) {
        const key = ((attacks << empty.length) | defenses) * 2 + Number(attackerTurn);
        if (memo.has(key)) return memo.get(key);
        if (--maxWork < 0) return false;
        const free = emptyMask & ~(attacks | defenses), stones = initial | defenses;
        // Passing is always a possible defense.
        let result = !attackerTurn && wins(attacks, defenses, true);
        if (attackerTurn || result) {
          let moves = free;
          while (moves) {
            const move = moves & -moves;
            moves ^= move;
            if (attackerTurn) {
              const taken = captured(stones, free ^ move);
              if (taken === stones) {
                // An unattached finishing move in a bulky eye also works when
                // the resulting stone has two distinct liberties (no snapback).
                const p = empty[31 - Math.clz32(move)];
                const breaths = adjacent[p].filter(n => index.has(n) &&
                  !((attacks | move) & (1 << index.get(n)))).length;
                const reachesWall = !(captured(attacks | move, 0, rim) & move);
                if (reachesWall || breaths >= 2) { result = true; break; }
              } else if (!taken && !captured(attacks | move, free ^ move, rim) &&
                         wins(attacks | move, defenses, false)) {
                result = true; break;
              }
            } else {
              // Suicide is illegal; boundary walls cannot be captured in this line.
              if (captured(attacks, free ^ move, rim) ||
                  (!captured(stones | move, free ^ move) && !wins(attacks, defenses | move, true))) { result = false; break; }
            }
          }
        }
        memo.set(key, result);
        return result;
      }
      if (wins(0, 0, false)) for (const group of chains) proven.push(...group.stones);
    }
  }
  return proven;
}
