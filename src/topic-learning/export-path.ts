export const TOPIC_EXPORT_ROOT = "wiki/qa/topic-learning";
export const isTopicExportPath = (path: string): boolean => /(?:^|\/)qa\/topic-learning\//i.test(path.replace(/\\/g, "/"));
