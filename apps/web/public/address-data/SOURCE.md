# 中国大陆四级地址选择数据

- 基础快照：[AreaCity-JsSpider-StatsGov 2025.251231.260403](https://github.com/xiangyuecn/AreaCity-JsSpider-StatsGov/releases/tag/2025.251231.260403)，提交 c6c6e35bea3066d674efe2cded189dc57a86，2026-04-03 采集版，文件 `ok_data_level4.csv`。上游综合国家地名信息库、高德和腾讯地图资料。许可证见同目录 `AREACITY-LICENSE.txt`。
- 本地仅保留中国大陆 31 个省级单位和代码、全名、下级关系。不包含坐标、边界或门牌信息。直辖市直接列区县，同名占位区县折叠。数组字段依次为 `[code, name, children?]`。
- 本版补录新疆和田地区的和康县、和安县及附件公告所载乡镇。移除旧父级下的赛图拉镇记录，保留更名后的昆岭镇。参见[和康县设立公告](https://www.xinjiang.gov.cn/xinjiang/tzgg/202412/624c97cbd6ef462e8b4ce0f234ac58c1.shtml)、[和安县设立公告](https://www.xinjiang.gov.cn/xinjiang/tzgg/202412/a0b3b3ac363546589618dd9d49cc7fd7.shtml)及[和田地区行政公署公告转录与代码索引](https://www.xzqh.org/show/china/2025/65/653229.html)。
- 这是有版本的公开资料快照。新设、撤并或未收录地名可以手动填写。应用运行时仅读取同源静态文件。
