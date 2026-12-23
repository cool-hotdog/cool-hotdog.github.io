// 题目存档：通过核验的 AI 题自动入库，带难度、分类、标签；来源在上传题库时再填。
// 只依赖一个同步的 sql(语句, ...参数) → 行数组，Durable Object 的 SQLite 和 node:sqlite 都能用。

// 与金科题库平台「题目分类」下拉框一致
export const CATEGORIES = ['公司金融', '金融计量', '资产定价', '金融工程', '衍生品', '货币银行', '国际金融', '证券投资', '风险管理',
  '微观经济学', '宏观经济学', '计量经济学', '产业组织', '发展经济学', '经济思想史', '财务分析', '概率统计', '金融安全'];
export const MATERIALS = ['课件', '往年题', '教材', '其他'];
// 平台的「题目来源类型」
export const SOURCE_TYPES = { '000': '自主出题', 100: '教科书（无答案）', 110: '教科书（有答案）', '010': '公开题库', '001': '教师题库' };

/** 接在复核提示词后面，让复核顺带给出存档标签，不多花一次调用。 */
export const labelPrompt = files => `

另外，在同一个 JSON 对象里再加一个字段 labels，供题目存档用，不影响前面各项判断：
"labels":{"difficulty":3,"category":"概率统计","points":["考点一","考点二"],"material":"课件"}
- difficulty：整道题的难度，整数 1–5。1 = 回忆定义或公式即可；2 = 辨析概念或代入一次公式；3 = 需要两步左右的推理或计算；4 = 多步推理，中间环节容易错；5 = 综合多个知识点的长链条推理。
- category：题目所属领域，从这些里选最贴近的一个：${CATEGORIES.join('、')}。确实都不沾边才写实际学科名（如“线性代数”）。
- points：本题考查的 1–3 个考点，用通用术语短语，每个不超过 15 字，不写课程名、文件名或页码。
- material：上面的页面属于哪种材料，从 ${MATERIALS.join('、')} 里选；“往年题”指试卷、习题或作业。${files.length ? `\n文件名：${files.join('；')}` : ''}`;

const phrase = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** 模型给的标签可能缺项或越界：不合格的留空，等人工补，不影响题目入库。 */
export function readLabels(raw) {
  const category = phrase(raw?.category, 20) || null;
  const points = (Array.isArray(raw?.points) ? raw.points : []).map(p => phrase(p, 30)).filter(Boolean).slice(0, 3);
  return {
    difficulty: Number.isInteger(raw?.difficulty) && raw.difficulty >= 1 && raw.difficulty <= 5 ? raw.difficulty : null,
    category,
    tags: [...new Set(category ? [...points, category] : points)],
    material: MATERIALS.includes(raw?.material) ? raw.material : null,
  };
}

const FILTERS = {
  category: 'category = ?',
  difficulty: 'difficulty = ?',
  level: 'level = ?',
  material: 'material = ?',
  sourceType: 'source_type = ?',
  tag: 'EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)',
};

const view = row => ({
  id: row.id, createdAt: row.created_at, level: row.level,
  difficulty: row.difficulty, category: row.category, tags: JSON.parse(row.tags), material: row.material,
  sourceType: row.source_type, sourceTypeLabel: SOURCE_TYPES[row.source_type] ?? null, sourceLabel: row.source_label,
  ...JSON.parse(row.body),
});

export function createBank(sql) {
  sql(`CREATE TABLE IF NOT EXISTS questions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, level TEXT NOT NULL,
    difficulty INTEGER, category TEXT, tags TEXT NOT NULL, material TEXT,
    source_type TEXT, source_label TEXT, body TEXT NOT NULL)`);
  const get = id => sql('SELECT * FROM questions WHERE id = ?', id).map(view)[0] ?? null;

  return {
    get,
    add({ level, question, labels, refs }) {
      const id = crypto.randomUUID();
      sql('INSERT INTO questions (id, created_at, level, difficulty, category, tags, material, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, new Date().toISOString(), level, labels.difficulty, labels.category, JSON.stringify(labels.tags), labels.material,
        JSON.stringify({ ...question, refs }));
      return id;
    },
    /** 按入库顺序翻页；after 传上一页返回的 next。 */
    list(query) {
      const where = ['seq > ?'], values = [Math.max(0, Math.trunc(Number(query.get('after'))) || 0)];
      for (const [name, clause] of Object.entries(FILTERS)) {
        const value = query.get(name);
        if (value) { where.push(clause); values.push(name === 'difficulty' ? Number(value) : value); }
      }
      if (query.get('sourced') === '0') where.push('source_type IS NULL');
      if (query.get('sourced') === '1') where.push('source_type IS NOT NULL');
      const limit = Math.min(200, Math.max(1, Math.trunc(Number(query.get('limit'))) || 50));
      const rows = sql(`SELECT * FROM questions WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?`, ...values, limit + 1);
      const page = rows.slice(0, limit);
      return { questions: page.map(view), next: rows.length > limit ? page.at(-1).seq : null };
    },
    /** 只改传入的字段。返回错误文字，或 null 表示成功。 */
    update(id, change) {
      const checks = {
        difficulty: ['difficulty', v => Number.isInteger(v) && v >= 1 && v <= 5],
        category: ['category', v => phrase(v, 21).length > 0 && v.length <= 20],
        tags: ['tags', v => Array.isArray(v) && v.length >= 1 && v.length <= 10 && v.every(t => typeof t === 'string' && t.trim() && t.length <= 30)],
        sourceType: ['source_type', v => v === null || (typeof v === 'string' && Object.hasOwn(SOURCE_TYPES, v))],
        sourceLabel: ['source_label', v => v === null || (typeof v === 'string' && v.length <= 200)],
      };
      const names = change && typeof change === 'object' && !Array.isArray(change) ? Object.keys(change) : [];
      if (!names.length) return '没有要改的字段';
      for (const name of names) {
        if (!Object.hasOwn(checks, name)) return `不能改的字段：${name.slice(0, 30)}`;
        if (!checks[name][1](change[name])) return `${name} 的值不对`;
      }
      sql(`UPDATE questions SET ${names.map(n => checks[n][0] + ' = ?').join(', ')} WHERE id = ?`,
        ...names.map(n => (n === 'tags' ? JSON.stringify(change[n]) : change[n])), id);
      return null;
    },
  };
}
