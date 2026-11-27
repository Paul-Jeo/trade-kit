# 英西德法合同固定条款：出处和用词

条款文字：`server/pdf/contract-clauses.json`（2026-11-27 Claude 写定）。结构和意思逐条对应现有中越合同（`server/pdf/render.py` 的 `render_contract`），只改了两处（Yuri 2026-11-27 定，见 spec 澄清记录）：第 4 条交货改成通用说法；第 8 条写明“中文与该语言书就，不一致时以中文为准”。

## 用词依据

| 概念 | 英 | 西 | 德 | 法 | 依据 |
|---|---|---|---|---|---|
| 贸易术语写法 | trade term (named place + Incoterms® version) | término comercial … versión de Incoterms® | Handelsklausel … Incoterms®-Version | règle commerciale … version des Incoterms® | ICC 推荐写法“规则 + 指定地点 + Incoterms 2020”，例：CIF Shanghai Incoterms 2020（[ICC Incoterms 2020 说明](https://cdn.thuvienphapluat.vn//uploads/Hoidapphapluat/2024/TTTT/240914/2020-Incoterms.pdf)；[ICC 国际销售示范合同](https://iccwbo.org/business-solutions/model-contracts-clauses/icc-model-international-sale-contract/)） |
| 不可抗力 | force majeure | fuerza mayor | höhere Gewalt | force majeure | [ICC 不可抗力和艰难情势条款](https://iccwbo.org/business-solutions/model-contracts-clauses/icc-force-majeure-and-hardship-clauses/)；CISG 第 79 条各语言官方文本（[UNCITRAL 西语版](https://uncitral.un.org/sites/uncitral.un.org/files/media-documents/uncitral/es/20-04610_ebook_spanish.pdf)、[法语版](https://uncitral.un.org/sites/uncitral.un.org/files/media-documents/uncitral/fr/20-04608_fr_cb_ebook.pdf)） |
| 适用法律 | governing law | ley aplicable | anwendbares Recht | droit applicable | [海牙国际商事合同法律选择原则](https://www.hcch.net/fr/instruments/conventions/full-text/?cid=135)；[GTAI 中国合同法](https://www.gtai.de/de/trade/china/recht/vertragsrecht-1949176) |
| 以中文为准 | the Chinese text shall prevail | prevalecerá la versión en chino | ist die chinesische Fassung maßgeblich | la version chinoise prévaut | 双语合同要明写哪种文本优先（[法国国际合同实务指南](https://www.victorisavocat.com/en/blog/le-contrat-international-tout-comprendre-pour-securiser-vos-operations-a-letranger)、[China Briefing](https://www.china-briefing.com/news/wie-sie-das-meiste-aus-ihren-chinesischen-vertragen-herausholen/)） |
| 隐蔽质量问题 | latent defects | defectos ocultos | versteckte Mängel | vices cachés | 各国民法常用词 |
| 工作日 | working days | días hábiles | Werktage | jours ouvrés | 各语言商务通用 |

## 写法约定

- 百分号：西、德、法写“50 %”（数字和 % 之间留空格），英文写“50%”。数字本身仍按二期的语言写法。
- 法语冒号、分号前留空格（“Devise de paiement : ”）。
- 甲方乙方：英 Party A / Party B，西 Parte A / Parte B，德 Partei A / Partei B，法 Partie A / Partie B，括号里写卖方、买方。
- 这是商务草案，签前请律师核实（页面提示和第 8 条都写了）。

## 还没有懂行的人看过

四种外文没有母语律师或业务员审过，属于“已知问题，不卡上线”。
