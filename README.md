# shopping-deal-finder

> 零依赖全网好价与买法查询 AI Skill / CLI —— 精简自 [PriceLens](https://github.com/wuliao00/PriceLens)（MIT）核心引擎，适配什么值得买 Nuxt 3 SSR，去掉全部桌面/移动 UI 外壳，只保留 5 个纯 Node.js（>= 18）脚本。

## 这是什么

把原本庞大的三端比价应用（Android + Electron + 浏览器扩展）剥离成极简的 **AI Skill + 命令行脚本**，专注于回答买前最常问的三个问题：

1. **最低大概能做到多少钱**（区分近 14 天有效价 vs 历史过期底价）
2. **在哪个平台 / 渠道**（京东自营、天猫超市、天猫国际、拼多多百亿补贴等）
3. **需要哪些前置条件**（满减券、国家补贴、88VIP、京东 PLUS、淘金币、凑单、晒单返现等完整优惠正文）

## 能力与边界（实话实说）

### ✅ 零配置直接可用
- **什么值得买（SMZDM）好价聚合**：直接解析 Nuxt 3 页面内置 `__NUXT_DATA__` 结构化 JSON，支持「最新时间排序 + 综合/历史神价」双通道合并，完整保留 `bl_reason` 优惠拆解文案、有效/过期状态、值不值评分与标签。
- **买家评论提取**：拉取爆料详情页评论，辅助判断“券还在不在 / 有没有更低买法 / 有没有坑”。
- **京东链接 / 短链解析**：解析 `item.jd.com`、`item.m.jd.com`、`u.jd.com`、`3.cn` 的规范商品标题用于全网检索。
- **B 站评测 + 商单/夸大风控**：WBI 签名检索评测视频，并内置商单词库 + 联合投稿标记 + 夸大话术检测（含「不恰饭 / 无广告」否定语境豁免）。
- **防噪过滤**：剔除手机壳/贴膜/数据线/“适用 xxx”配件、图书说明书及串品牌干扰项。

### ❌ 明确做不到的
- **不查京东 / 淘宝 / 拼多多实时标价**：三大平台匿名查价接口均已封禁/风控，本工具仅基于公开好价社区数据。如需实时在售价与实时隐藏券，请自行接入拼多多多多进宝 / 京东联盟等官方 API。
- **不适合冷门白牌 / 小店商品**：仅覆盖值得买有爆料记录的品牌标准品。
- **不提供后台常驻盯价与 UI**。

## 目录结构

```text
shopping-deal-finder/
├── SKILL.md                  # AI Skill 指令文档（适用于支持 Agent Skills 规范的工具）
├── README.md
├── LICENSE                   # MIT
└── scripts/
    ├── deal_cli.js           # CLI 入口，输出结构化 JSON
    ├── sources.js            # 值得买 Nuxt3 / 详情评论 / 京东标题 / B站 WBI 评测
    ├── http.js               # 零依赖原生 fetch + 同域名限流 / 重试 / 反爬识别
    ├── relevance.js          # 相关性防噪过滤
    └── content_risk.js       # 商单 / 夸大宣传规则判定
```

## 快速使用

### 方式一：作为命令行工具运行（需 Node.js >= 18，零 `npm install`）

```bash
# 查询好价 + 首条爆料买家评论
node scripts/deal_cli.js --query "索尼 WH-1000XM5" --comments 1

# 同时拉取 B 站评测及商单/夸大风控标记
node scripts/deal_cli.js --query "索尼 WH-1000XM5" --comments 1 --reviews

# 解析京东链接标题并检索全网好价
node scripts/deal_cli.js --input "https://item.jd.com/100038004353.html"

# 查看单条值得买爆料详情与评论区反馈
node scripts/deal_cli.js --detail "https://www.smzdm.com/p/184386241/"
```

常用参数：
- `--sort both|time|score`：排序模式，默认 `both`
- `--active-only`：仅保留有效爆料
- `--official-only`：仅保留带自营/官旗/百亿补贴特征的条目
- `--raw`：关闭配件/图书/品牌过滤
- `--limit <N>`：最多返回条数（默认 15）

### 方式二：作为 AI Skill 安装

将整个仓库目录放到你的 AI Agent 技能目录中（例如 `~/.gemini/config/skills/shopping-deal-finder/` 或项目下的 `.agents/skills/shopping-deal-finder/`），AI 在收到商品名、商品链接或 App 分享文案时即可自动调用。

## 致谢与协议

- 核心相关性过滤（`relevance.js`）、商单风控（`content_risk.js`）、B 站 WBI 签名与京东移动页解析思路移植并精简自 [wuliao00/PriceLens](https://github.com/wuliao00/PriceLens)（MIT License）。
- 本项目同样采用 **MIT License** 开源，详见 [LICENSE](LICENSE)。
- 所有数据均来自第三方站点公开页面，仅供个人学习与研究使用。
