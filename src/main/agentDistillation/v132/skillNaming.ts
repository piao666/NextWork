export const skillNamingPolicy = 'semantic-english-chinese-display-v1';

export const skillNamingInstructions = `# 技能展示名称与内部标识（覆盖上文同类命名要求）
SKILL 输出中的 YAML name 使用与中文技能名含义一致的英文短名（小写 kebab-case），例如“推荐会议室”对应 recommend-meeting-room。不把 distilled-twin-... 或 skill-01 当成英文名称，不用随机编号替代语义。中文正文标题保持已裁决名称；不要为翻译改动业务含义。
分配的技能标识仅供程序建立隔离目录、绑定及去重；程序会把英文展示名保存为 nameEn、中文展示名保存为 nameZh，并保留原内部运行标识。你无需猜测内部路径或新增文件。
AGENTS 任务路由的“使用「…」”写中文技能展示名称，不暴露内部标识；对应关系仅来自技能标识表，没有实际技能时不能补造路由。`;
