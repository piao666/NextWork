/**
 * 层次聚类，照原型 methods.cluster_labels（79–84 行）：
 *   linkage(pdist(E, "cosine"), method="average")，fcluster(Z, t, criterion="distance")
 * 阈值 t 是余弦距离（1 − 余弦相似度），不是相似度：合并距离 ≤ t 的并成一组。
 *
 * 算法照本机 scipy 1.17.1 的实现逐步写：
 * - pdist cosine：先算每行范数（顺序累加再开方），再 1 − 点积/(范数积)，绝对值超过 1 时截成 ±1（scipy/spatial/src/distance_impl.h）。
 * - average linkage：scipy 用 NN-chain（_hierarchy.nn_chain），Lance-Williams 平均更新 (nx·d_xi + ny·d_yi)/(nx+ny)；
 *   结果按距离稳定排序后用并查集重新编号（_hierarchy.label）。
 * - fcluster distance：每个节点子树里的最大合并距离 ≤ t 的成一个簇；簇号按 scipy cluster_monocrit 的深度优先顺序从 1 编起。
 * 簇号只影响原型存下的 "cluster" 字段；进提示词的组按组内最小文档编号排序，和簇号无关。
 *
 * 浮点：累加顺序照 C 实现写（顺序累加）。scipy 的 C 代码编译时可能用了乘加融合（FMA），理论上会有末位差别，
 * 只有合并距离恰好落在阈值附近 1e-15 以内时才会影响切分；验证时簇和原型逐篇比对。
 */

/** numpy 的 pairwise_sum（numpy/_core/src/umath/loops_utils.h.src，PW_BLOCKSIZE = 128）。 */
function pairwiseSum(a: Float64Array, off: number, n: number): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[off + i];
    return res;
  }
  if (n <= 128) {
    let r0 = a[off], r1 = a[off + 1], r2 = a[off + 2], r3 = a[off + 3];
    let r4 = a[off + 4], r5 = a[off + 5], r6 = a[off + 6], r7 = a[off + 7];
    let i = 8;
    for (; i < n - (n % 8); i += 8) {
      r0 += a[off + i]; r1 += a[off + i + 1]; r2 += a[off + i + 2]; r3 += a[off + i + 3];
      r4 += a[off + i + 4]; r5 += a[off + i + 5]; r6 += a[off + i + 6]; r7 += a[off + i + 7];
    }
    let res = ((r0 + r1) + (r2 + r3)) + ((r4 + r5) + (r6 + r7));
    for (; i < n; i++) res += a[off + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return pairwiseSum(a, off, n2) + pairwiseSum(a, off + n2, n - n2);
}

/** 原型 common.embed（394–395 行）：v / np.linalg.norm(v, axis=1, keepdims=True)。范数用 numpy 的 pairwise 求和。 */
export function normalizeRow(v: ArrayLike<number>): Float64Array {
  const x = Float64Array.from(v);
  const sq = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) sq[i] = x[i] * x[i];
  const norm = Math.sqrt(pairwiseSum(sq, 0, sq.length));
  for (let i = 0; i < x.length; i++) x[i] = x[i] / norm;
  return x;
}

function condensedIndex(n: number, i: number, j: number): number {
  if (i < j) return n * i - (i * (i + 1)) / 2 + (j - i - 1);
  return n * j - (j * (j + 1)) / 2 + (i - j - 1);
}

/** scipy pdist(E, "cosine")，返回压缩距离矩阵（长度 n(n-1)/2）。 */
export function pdistCosine(E: Float64Array[]): Float64Array {
  const n = E.length;
  const d = n ? E[0].length : 0;
  const norms = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const u = E[i];
    for (let k = 0; k < d; k++) s += u[k] * u[k];
    norms[i] = Math.sqrt(s);
  }
  const out = new Float64Array((n * (n - 1)) / 2);
  let p = 0;
  for (let i = 0; i < n; i++) {
    const u = E[i];
    for (let j = i + 1; j < n; j++) {
      const v = E[j];
      let s = 0;
      for (let k = 0; k < d; k++) s += u[k] * v[k];
      let c = s / (norms[i] * norms[j]);
      if (Math.abs(c) > 1) c = c > 0 ? 1 : -1;
      out[p++] = 1 - c;
    }
  }
  return out;
}

/** 链接矩阵的一行：[左, 右, 距离, 篇数]，和 scipy 的 Z 相同。 */
export type LinkRow = [number, number, number, number];

/** scipy linkage(y, method="average")：NN-chain + 稳定排序 + 重新编号。 */
export function linkageAverage(dists: Float64Array, n: number): LinkRow[] {
  const D = Float64Array.from(dists);
  const size = new Int32Array(n).fill(1);
  const chain = new Int32Array(n);
  let chainLen = 0;
  const Z: LinkRow[] = [];
  let x = 0;
  let y = 0;
  for (let k = 0; k < n - 1; k++) {
    if (chainLen === 0) {
      chainLen = 1;
      for (let i = 0; i < n; i++) {
        if (size[i] > 0) {
          chain[0] = i;
          break;
        }
      }
    }
    let currentMin: number;
    for (;;) {
      x = chain[chainLen - 1];
      if (chainLen > 1) {
        y = chain[chainLen - 2];
        currentMin = D[condensedIndex(n, x, y)];
      } else currentMin = Infinity;
      for (let i = 0; i < n; i++) {
        if (size[i] === 0 || x === i) continue;
        const dist = D[condensedIndex(n, x, i)];
        if (dist < currentMin) {
          currentMin = dist;
          y = i;
        }
      }
      if (chainLen > 1 && y === chain[chainLen - 2]) break;
      chain[chainLen] = y;
      chainLen++;
    }
    chainLen -= 2;
    if (x > y) [x, y] = [y, x];
    const nx = size[x];
    const ny = size[y];
    Z.push([x, y, currentMin, nx + ny]);
    size[x] = 0;
    size[y] = nx + ny;
    for (let i = 0; i < n; i++) {
      const ni = size[i];
      if (ni === 0 || i === y) continue;
      D[condensedIndex(n, i, y)] = (nx * D[condensedIndex(n, i, x)] + ny * D[condensedIndex(n, i, y)]) / (nx + ny);
    }
  }
  // np.argsort(Z[:, 2], kind="mergesort")：稳定排序
  const order = Z.map((_, i) => i).sort((a, b) => Z[a][2] - Z[b][2] || a - b);
  const sorted = order.map((i) => [...Z[i]] as LinkRow);
  // _hierarchy.label：并查集重新编号
  const parent = new Int32Array(2 * n - 1).map((_, i) => i);
  const usize = new Int32Array(2 * n - 1).fill(1);
  let nextLabel = n;
  const find = (v: number): number => {
    let r = v;
    while (parent[r] !== r) r = parent[r];
    let p = v;
    while (parent[p] !== r) {
      const nx2 = parent[p];
      parent[p] = r;
      p = nx2;
    }
    return r;
  };
  for (const row of sorted) {
    const xr = find(row[0]);
    const yr = find(row[1]);
    if (xr < yr) {
      row[0] = xr;
      row[1] = yr;
    } else {
      row[0] = yr;
      row[1] = xr;
    }
    parent[xr] = nextLabel;
    parent[yr] = nextLabel;
    const s = usize[xr] + usize[yr];
    usize[nextLabel] = s;
    nextLabel++;
    row[3] = s;
  }
  return sorted;
}

/** scipy fcluster(Z, t, criterion="distance")：返回每个点的簇号（从 1 开始）。 */
export function fclusterDistance(Z: LinkRow[], t: number, n: number): number[] {
  const T = new Array<number>(n).fill(0);
  if (n === 1) return [1];
  // get_max_dist_for_each_cluster：子树里的最大合并距离
  const MD = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const [l, r, dist] = Z[i];
    let m = dist;
    if (l >= n) m = Math.max(m, MD[l - n]);
    if (r >= n) m = Math.max(m, MD[r - n]);
    MD[i] = m;
  }
  // cluster_monocrit：深度优先，先左后右，叶子在两个子树都走完后编号
  const visited = new Uint8Array(2 * n - 1);
  const stack: number[] = [2 * n - 2];
  let nCluster = 0;
  let leader = -1;
  while (stack.length) {
    const root = stack[stack.length - 1] - n;
    const lc = Z[root][0];
    const rc = Z[root][1];
    if (leader === -1 && MD[root] <= t) {
      leader = root;
      nCluster++;
    }
    if (lc >= n && !visited[lc]) {
      visited[lc] = 1;
      stack.push(lc);
      continue;
    }
    if (rc >= n && !visited[rc]) {
      visited[rc] = 1;
      stack.push(rc);
      continue;
    }
    if (lc < n) {
      if (leader === -1) nCluster++;
      T[lc] = nCluster;
    }
    if (rc < n) {
      if (leader === -1) nCluster++;
      T[rc] = nCluster;
    }
    if (leader === root) leader = -1;
    stack.pop();
  }
  return T;
}

/** methods.cluster_labels：E 是归一化后的向量，thr 是余弦距离阈值（原型选定 0.34）。 */
export function clusterLabels(E: Float64Array[], thr: number): number[] {
  if (E.length === 0) return [];
  if (E.length === 1) return [1];
  const Z = linkageAverage(pdistCosine(E), E.length);
  return fclusterDistance(Z, thr, E.length);
}
