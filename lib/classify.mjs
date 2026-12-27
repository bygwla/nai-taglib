/**
 * 自动分标签引擎
 *
 * 三层策略（优先级从高到低）：
 *   1. 用户自定义规则（数据库里的关键词 → 分类，可随时增删）
 *   2. 内置词库 + 正则 + 结构启发式（离线、毫秒级）
 *   3. 未命中 → other（可在界面上手动改，或调 AI 兜底重新分类）
 */

export const CATEGORIES = [
  { id: 'quality', name: '质量词', color: '#f6c945', hint: 'masterpiece / best quality / highres …' },
  { id: 'negative', name: '负面词', color: '#ef4444', hint: 'worst quality / bad anatomy / watermark …' },
  { id: 'rating', name: '分级', color: '#a855f7', hint: 'general / nsfw / explicit / year 2024' },
  { id: 'artist', name: '画师', color: '#f472b6', hint: 'by xxx / artist:xxx' },
  { id: 'style', name: '画风', color: '#fb923c', hint: 'anime / watercolor / pixel art …' },
  { id: 'subject', name: '主体人数', color: '#38bdf8', hint: '1girl / solo / duo / group' },
  { id: 'character', name: '角色IP', color: '#22d3ee', hint: 'cosplay / 具体角色名' },
  { id: 'oc', name: 'OC角色', color: '#fb7185', hint: '自己的原创角色 / 常驻人设' },
  { id: 'appearance', name: '外貌', color: '#34d399', hint: '发型 / 眼睛 / 体型 / 耳朵尾巴' },
  { id: 'expression', name: '表情', color: '#facc15', hint: 'smile / blush / tears …' },
  { id: 'pose', name: '姿势动作', color: '#4ade80', hint: 'sitting / arms up / looking at viewer' },
  { id: 'clothing', name: '服装', color: '#818cf8', hint: 'dress / uniform / stockings …' },
  { id: 'accessory', name: '配饰', color: '#c084fc', hint: 'glasses / hair ornament / choker' },
  { id: 'object', name: '道具物品', color: '#94a3b8', hint: 'sword / book / teacup …' },
  { id: 'background', name: '场景背景', color: '#2dd4bf', hint: 'background / outdoors / forest …' },
  { id: 'lighting', name: '光照氛围', color: '#f59e0b', hint: 'lighting / sunset / neon …' },
  { id: 'camera', name: '构图镜头', color: '#60a5fa', hint: 'close-up / from above / pov …' },
  { id: 'effect', name: '特效', color: '#e879f9', hint: 'lens flare / sparkle / particles' },
  { id: 'text', name: '文字标识', color: '#cbd5e1', hint: 'text / logo / speech bubble' },
  { id: 'other', name: '其他', color: '#64748b', hint: '没认出来的，可手动改或 AI 兜底' },
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

const words = (s) => s.split('|').map((x) => x.trim()).filter(Boolean);

// 词库：越长越具体的关键词优先级越高（按字符长度计分）
const LEX = {
  quality: words(`masterpiece|best quality|amazing quality|very aesthetic|very awa|high quality|good quality|normal quality|best aesthetic|highres|absurdres|hires|ultra detailed|extremely detailed|highly detailed|intricate details|ultra-detailed|detailed|8k|4k|2k|uhd|hdr|sharp focus|professional|award winning|award-winning|newest|recent|trending|top quality|great quality|official art quality`),
  negative: words(`worst quality|low quality|bad quality|bad anatomy|bad hands|bad proportions|bad perspective|bad feet|bad face|poorly drawn face|poorly drawn hands|extra digits|fewer digits|missing fingers|extra limbs|extra arms|extra legs|extra fingers|missing limbs|fused fingers|mutated hands|malformed limbs|malformed hands|deformed|disfigured|anatomically incorrect|long neck|duplicate|mutation|mutated|ugly|watermark|signature|username|artist name|web address|jpeg artifacts|out of frame|censored|mosaic censoring|bar censor|displeasing|displeasing face|worst aesthetic|extra digit|missing digit|bad eyes|poorly drawn|lowres|blurry|out of focus|error|gross proportions`),
  rating: words(`general|sensitive|nsfw|explicit|questionable|safe|year 2020|year 2021|year 2022|year 2023|year 2024|year 2025|year 2026`),
  character: words(`cosplay|\\(cosplay\\)|hatsune miku|kagamine rin|kagamine len|megurine luka|akita neru|kasane teto|miku nakano|gawr gura|amelia watson|mori calliope|takanashi kiara|ninomae ina'nis|hoshimachi suisei|usada pekora|sakura miko|hakurei reimu|kirisame marisa|cirno|sakuya izayoi|remilia scarlet|flandre scarlet|koishi komeiji|genshin impact|arknights|blue archive|vocaloid|touhou`),
  subject: words(`otoko no ko|mature female|mature male|mesugaki|no humans|solo|duo|trio|group|multiple girls|multiple boys|multiple others|couple|harem|girl|boy|loli|shota`),
  appearance: words(`very long hair|long hair|short hair|medium hair|twintails|twin tails|low twintails|ponytail|side ponytail|twin braids|braid|braids|french braid|hair bun|double bun|bun|ahoge|blunt bangs|side bangs|swept bangs|parted bangs|bangs|hair between eyes|hair over one eye|hair over shoulder|hair intakes|drill hair|wavy hair|curly hair|straight hair|messy hair|wet hair|floating hair|gradient hair|multicolored hair|two-tone hair|streaked hair|colored inner hair|two side up|sidelocks|hair spread out|blonde hair|black hair|brown hair|white hair|silver hair|grey hair|grey|red hair|pink hair|purple hair|blue hair|green hair|orange hair|aqua hair|platinum blonde hair|heterochromia|blue eyes|red eyes|green eyes|yellow eyes|purple eyes|orange eyes|pink eyes|aqua eyes|black eyes|white eyes|grey eyes|brown eyes|gold eyes|eyes|iris|eyelashes|long eyelashes|thick eyebrows|eyebrows|tsurime|tareme|mole under eye|mole|freckles|pale skin|dark skin|tanned|tanned skin|skin|breasts|small breasts|medium breasts|large breasts|huge breasts|flat chest|cleavage|navel|collarbone|thigh gap|thick thighs|thighs|long legs|slender|muscular|muscular male|abs|toned|cat ears|fox ears|wolf ears|dog ears|rabbit ears|bear ears|mouse ears|animal ears|elf ears|pointy ears|ears|horns|cat tail|fox tail|tail|wings|angel wings|demon wings|feathered wings|fin|scales|fangs|sharp teeth|tattoo|body writing|scar on face|scar|facial mark|facial tattoo|shark|pupils|slit pupils|heart-shaped pupils`),
  expression: words(`light smile|smile|grin|open mouth|closed mouth|parted lips|smirk|full-face blush|blush|pout|frown|annoyed|angry|rage|surprised|shocked|expressionless|emotionless|half-closed eyes|closed eyes|one eye closed|wink|tongue out|drooling|laughing|giggle|shy|embarrassed|serious|worried|sad|crying|tears|streaming tears|teary eyes|sleepy|hungry|bored|thinking|smug|seductive|naughty face|ahegao|orgasm|kiss|yandere|scared|confused|determined|sighing|blush stickers`),
  pose: words(`standing|sitting|seiza|wariza|lying|on back|on stomach|on side|all fours|kneeling|squatting|crouching|walking|running|jumping|flying|floating|leaning forward|leaning back|arms up|arm up|arms behind back|arms behind head|hand up|hands up|crossed arms|hand on hip|hands on hips|hand on own chest|hand on own cheek|hand to mouth|outstretched arm|reaching out|pointing|waving|salute|holding hands|hug from behind|hug|embrace|carrying|princess carry|dancing|fighting stance|spread arms|spread legs|crossed legs|legs up|knees up|head tilt|looking at viewer|looking away|looking back|looking to the side|looking up|looking down|bowing|stretching|yawning|sleeping|eating|drinking|reading|brushing teeth|hand on own stomach|hands on own hips|self hug|arms at sides|straight-on|contrapposto|head rest|arm support|holding`),
  camera: words(`extreme close-up|close-up|from above|from below|from side|from behind|from front|from outside|upper body|lower body|full body|cowboy shot|wide shot|medium shot|portrait|dutch angle|dynamic angle|point of view|first-person view|pov|depth of field|blurry background|blurry foreground|foreshortening|fisheye|perspective|panorama|vanishing point|rule of thirds|composition|selfie|mirror selfie|side profile|profile|facing viewer|cropped|zoomed in|wide angle|telephoto|focus|bokeh|shot`),
  lighting: words(`backlighting|side lighting|soft lighting|hard lighting|rim lighting|dappled sunlight|sunlight|sunbeam|sun rays|light rays|god rays|dramatic lighting|cinematic lighting|volumetric lighting|neon lights|neon|moonlight|sunset|sunrise|dusk|dawn|twilight|golden hour|blue hour|overexposed|underexposed|spotlight|chiaroscuro|glowing|glow|glowing eyes|shadow|shadows|cast shadow|lighting|light|bloom|sun`),
  background: words(`simple background|white background|black background|grey background|gradient background|transparent background|two-tone background|background|outdoors|indoors|night sky|starry sky|cloudy sky|blue sky|sky|stars|space|galaxy|ocean|sea|underwater|beach|shore|water|river|lake|pond|waterfall|mountains|mountain|forest|tree|trees|grass|field|flower field|garden|city|cityscape|skyline|street|road|building|buildings|house|room|bedroom|classroom|kitchen|bathroom|cafe|restaurant|library|ruins|dungeon|castle|temple|church|shrine|torii|snow|snowing|rain|raining|fog|mist|desert|cave|stage|arena|bridge|alley|market|park|interior|exterior|night|day|summer|winter|autumn|spring`),
  clothing: words(`wedding dress|long dress|short dress|sundress|china dress|gothic lolita|frilled dress|one-piece swimsuit|school swimsuit|sailor uniform|school uniform|gym uniform|military uniform|police uniform|nurse uniform|maid outfit|pleated skirt|long skirt|miniskirt|trench coat|business suit|track suit|thigh boots|high heels|fingerless gloves|sailor collar|swim briefs|garter belt|thigh strap|zettai ryouiki|nightgown|jumpsuit|swimwear|t-shirt|tshirt|shirt|blouse|blazer|sweater|hoodie|jacket|coat|cardigan|vest|suit|skirt|shorts|pants|jeans|trousers|overalls|uniform|serafuku|kimono|haori|yukata|hanfu|qipao|cheongsam|lolita|apron|maid|lingerie|underwear|bra|panties|panty|swimsuit|bikini|leotard|bodysuit|catsuit|stockings|thighhighs|pantyhose|tights|legwear|socks|boots|shoes|sandals|sneakers|gloves|scarf|hat|cap|beret|witch hat|dress|ribbon|hair ribbon|bowtie|necktie|tie|belt|cape|cloak|armor|robe|veil|towel|naked|nude|topless|bottomless|barefoot|bare legs|bare shoulders|off shoulder|bare arms|collar|pajamas|sweatshirt|shawl|fur trim|frills|lace|sari|sarong|zipper`),
  accessory: words(`hair ornament|hairclip|hair clip|hairband|headband|headdress|headpiece|hair flower|hair bow|hair ribbon|hair bobbles|hairpin|kanzashi|round eyewear|sunglasses|glasses|eyewear|earrings|earring|necklace|pendant|choker|bracelet|ring|ear piercing|navel piercing|piercing|halo|mask|eyepatch|goggles|headphones|scrunchie|tiara|crown|dog tags|harness|bandaid|plaster|chain`),
  object: words(`teddy bear|stuffed animal|game controller|handgun|wine glass|coffee cup|teacup|teapot|potted plant|pencil|sword|katana|dagger|knife|gun|rifle|pistol|staff|wand|scepter|umbrella|parasol|book|notebook|cup|mug|bottle|glass|plate|bowl|food|cake|candy|apple|ice cream|flower|bouquet|plant|vase|guitar|violin|piano|cello|flute|microphone|smartphone|cellphone|phone|camera|handbag|backpack|bag|luggage|chair|table|desk|bed|pillow|blanket|mirror|window|door|curtain|candle|lantern|balloon|kite|robot|mecha|car|bicycle|motorcycle|boat|ship|train|airplane|clock|scissors|doll|plush|keyboard|computer|sign|key|rope|whip|cigarette|flag|banner|weapon|shield|spear|axe|hammer|scythe|bow and arrow|arrow|pocky|strawberry|cherry|lemon|ice|cookie|donut|hamburger|noodle|dango|bento`),
  effect: words(`chromatic aberration|lens flare|motion blur|motion lines|light particles|falling petals|magic circle|glowing aura|speed lines|film grain|vignetting|sparkle|sparkles|particles|dust|smoke|fire|flame|flames|fireflies|petals|splash|ripple|aura|energy|magic|spell|glitch|noise|grain|halftone|screen tone|transparent|steam|fog effect|wind effect|snowflakes|bubbles|star (symbol)|emphasis lines|impact lines`),
  text: words(`speech bubble|thought bubble|comic panel|english text|japanese text|chinese text|korean text|twitter username|patreon username|twitter logo|letterboxed|copyright|logo|watermark|signature|text|caption|border|frame|dated|web address|artist name|username`),
  style: words(`anime screencap|thick brushstrokes|traditional media|concept art|official art|cover art|game cg|visual novel|art nouveau|art deco|lineart|line art|rough sketch|anime coloring|thick lineart|thin lineart|anime style|flat colors|flat color|cel shading|cel shaded|flat shading|pixel art|retro artstyle|pastel colors|muted colors|vibrant colors|high contrast|color palette|watercolor|oil painting|acrylic|gouache|ink wash|sumi-e|painting|photorealistic|photo|photograph|realistic|sketch|monochrome|greyscale|grayscale|sepia|vaporwave|synthwave|ukiyo-e|pop art|impasto|painterly|minimalism|minimalist|abstract|surreal|expressionism|impressionism|cubism|baroque|renaissance|isometric|low poly|voxel|8-bit|16-bit|3d render|3d|anime|manga|comic|cartoon|cartoonish|chibi|stylized|illustration|doujin|sticker|poster|vector|cg|brush strokes|ink|animation`),
};

// —— 预处理：把词库编译成带边界校验的检索项 ——
const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
function escapeRe(s) {
  return s.replace(ESCAPE_RE, '\\$&');
}

const INDEX = [];
for (const [cat, list] of Object.entries(LEX)) {
  for (const kw of list) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRe(kw)}([^a-z0-9]|$)`, 'i');
    INDEX.push({ cat, kw, re, score: kw.length });
  }
}
// 长词优先，便于提前命中
INDEX.sort((a, b) => b.score - a.score);

const CAT_PRIORITY = Object.fromEntries(CATEGORIES.map((c, i) => [c.id, CATEGORIES.length - i]));

const NEGATIVE_HINTS = words(`worst quality|low quality|bad anatomy|bad hands|extra digits|fewer digits|watermark|signature|username|jpeg artifacts|poorly drawn|deformed|disfigured|mutated|extra limbs|missing limbs|fused fingers|long neck|worst aesthetic|bad proportions|out of frame|bar censor|mosaic censoring|anatomically incorrect|error`);

const REGEX_RULES = [
  { name: '人数', re: /^(\d+\+?\s*(girls?|boys?|others?)|no humans|solo|duo|trio|group|multiple (girls|boys|others)|couple|two-tone|harem)$/i, cat: 'subject' },
  { name: '画师', re: /^(by\s|artist\s*:|art\s*by\s|style of\s)/i, cat: 'artist' },
  { name: '年份', re: /^year\s+\d{4}$/i, cat: 'rating' },
  { name: '分辨率', re: /^\d{3,5}\s*x\s*\d{3,5}$/i, cat: 'other' },
];

const HINTS = [
  { re: /\b(from|angle|shot|view|close-up|focus|perspective|framing|zoom)\b/, cat: 'camera' },
  { re: /\b(light|lighting|sun|shadow|glow|neon|moon|flare|backlit)\b/, cat: 'lighting' },
  { re: /\b(background|outdoors|indoors|scene|landscape|sky)\b/, cat: 'background' },
  { re: /\b(dress|shirt|skirt|uniform|coat|jacket|kimono|suit|outfit|wear)\b/, cat: 'clothing' },
  { re: /\b(hair|eyes|eyebrow|skin|breasts|thighs|legs|ears|tail|wings|horns)\b/, cat: 'appearance' },
  { re: /\b(sitting|standing|arms?|hands?|legs?|lying|kneel|crouch|leaning)\b/, cat: 'pose' },
  { re: /\b(smile|expression|face|mouth|grin|blush|tears)\b/, cat: 'expression' },
  { re: /\b(style|render|artwork|artstyle|medium)\b/, cat: 'style' },
  { re: /\b(art|artist)\b/, cat: 'style' },
];

/**
 * 分类单个 tag
 * @param {string} rawName
 * @param {{negative?: boolean, userRules?: Array<{keyword: string, category: string}>, preferCategory?: string}} opts
 * @returns {{category: string, score: number, via: string, matched?: string}}
 */
export function classifyTag(rawName, opts = {}) {
  const name = String(rawName ?? '')
    .replace(/\\([()\[\]{}])/g, '$1')
    .replace(/_/g, ' ')
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!name) return { category: 'other', score: 0, via: 'empty' };
  if (opts.preferCategory && CATEGORY_MAP[opts.preferCategory]) {
    return { category: opts.preferCategory, score: 900, via: 'inherited' };
  }

  // 1. 用户规则（支持 "包含" 匹配，长词优先）
  const rules = (opts.userRules || [])
    .filter((r) => r && r.keyword && CATEGORY_MAP[r.category])
    .sort((a, b) => b.keyword.length - a.keyword.length);
  for (const r of rules) {
    const kw = String(r.keyword).toLowerCase().trim();
    if (!kw) continue;
    if (name === kw || name.includes(kw)) {
      return { category: r.category, score: 1000 + kw.length, via: 'user-rule', matched: r.keyword };
    }
  }

  // 2. 规则型
  for (const rule of REGEX_RULES) {
    if (rule.re.test(name)) return { category: rule.cat, score: 800, via: `regex:${rule.name}` };
  }

  // 3. 负面词优先（即使写在正向里也归到负面词，方便清理）
  for (const kw of NEGATIVE_HINTS) {
    if (name.includes(kw)) return { category: 'negative', score: 700 + kw.length, via: 'negative-hint', matched: kw };
  }

  // 4. 词库匹配
  let best = null;
  for (const item of INDEX) {
    if (item.re.test(name)) {
      if (!best || item.score > best.score) best = item;
      break; // INDEX 已按长度降序，首个命中即最优
    }
  }
  if (best) return { category: best.cat, score: best.score, via: 'lexicon', matched: best.kw };

  // 5. 结构启发式
  for (const h of HINTS) {
    if (h.re.test(name)) return { category: h.cat, score: 50, via: 'hint' };
  }

  return { category: opts.negative ? 'negative' : 'other', score: 0, via: 'default' };
}

export function categoryMeta(id) {
  return CATEGORY_MAP[id] || CATEGORY_MAP.other;
}
