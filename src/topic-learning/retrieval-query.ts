import { retrievalTerms } from "../retrieval/chunks";
import type { TopicNodeSpec, TopicStudy } from "./study";

const academicTerms: Record<string, string[]> = {
	研究方法: ["methodology", "methods"], 方法: ["method"], 实验: ["experiment"], 结果: ["results"],
	结论: ["conclusion"], 局限: ["limitation"], 讨论: ["discussion"], 机制: ["mechanism"],
	样本量: ["sample size"], 对照组: ["control group"], 随机对照: ["randomized controlled", "randomised controlled"],
	置信区间: ["confidence interval"], 显著性: ["significance"], 相关性: ["correlation"], 回归: ["regression"],
	因果推断: ["causal inference"], 偏差: ["bias"], 偏倚: ["bias"], 统计: ["statistical"],
	机器学习: ["machine learning"], 深度学习: ["deep learning"], 强化学习: ["reinforcement learning"], 神经网络: ["neural network"],
	注意力: ["attention"], 大语言模型: ["large language model", "llm"], 检索增强生成: ["retrieval augmented generation", "rag"],
	训练: ["training"], 数据集: ["dataset"], 测试集: ["test set"], 模型: ["model"], 算法: ["algorithm"], 损失函数: ["loss function"],
	消融: ["ablation"], 评估: ["evaluation", "assessment"], 验证: ["validation"], 交叉验证: ["cross-validation", "cross validation"],
	准确率: ["accuracy"], 精确率: ["precision"], 召回率: ["recall"], 泛化: ["generalization"], 过拟合: ["overfitting"],
	校准: ["calibration"], 鲁棒性: ["robustness"], 敏感性: ["sensitivity"], 特异性: ["specificity"],
	蛋白质: ["protein"], 基因: ["gene"], 基因表达: ["gene expression"], 单细胞: ["single-cell", "single cell"],
	细胞: ["cell"], 肿瘤: ["tumor", "tumour"], 癌症: ["cancer"], 免疫: ["immune"], 临床试验: ["clinical trial"],
};

export function topicRetrievalQuery(study: TopicStudy, spec: TopicNodeSpec): string {
	const parent = spec.branchId && study.nodes.find(node => node.id === spec.parentId);
	if (!parent) return spec.question;
	return [...new Set([spec.question.slice(0, 400), parent.question.slice(0, 250), parent.title, study.session.intent.topic]
		.map(text => text.replace(/\s+/g, " ").trim()).filter(Boolean))].join("\n");
}

export function topicQueryTerms(question: string) {
	const query = question.normalize("NFKC").toLowerCase().trim();
	const expansions = Object.entries(academicTerms).filter(([zh]) => query.includes(zh)).flatMap(([, en]) => en);
	const lines = query.split("\n").filter(line => !/^(?:为什么|为何|具体怎么做|怎么做|如何做|具体呢|然后呢|什么意思|请举例)[？?。！!]*$/.test(line));
	const terms = new Set([...lines.slice(0, 4).flatMap(line => retrievalTerms(line).slice(0, 32)), ...expansions]);
	const phrase = lines[0];
	return {
		expanded: [question, ...expansions].join(" ").slice(0, 1000),
		score(text: string, section = "") {
			const body = text.normalize("NFKC").toLowerCase();
			const heading = section.normalize("NFKC").toLowerCase();
			let score = phrase && body.includes(phrase) ? 16 : 0;
			for (const term of terms) score += body.includes(term) ? 1 : heading.includes(term) ? 0.5 : 0;
			return score;
		},
	};
}
