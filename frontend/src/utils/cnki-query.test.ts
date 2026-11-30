/**
 * 知网检索式构造单测（2026-11-30 真实知网实测规则的固化）。
 *
 * 规则来源：知网高级检索同一检索项支持 `*`/`+`/`-`/括号/半角引号，
 * 运算符前后留空格、检索词含空格或特殊符号必须加半角引号、单次输入 ≤120 字符。
 * 实测结论：技术锚点（STM32/BERT）用篇关摘组合命中精度最高（43 条首条即目标），
 * 无锚点时主题或运算召回最稳；关键词字段全 AND 会 0 条。
 */
import { describe, expect, it } from "vitest";

import {
  buildBalancedQuery,
  buildCnkiQueries,
  buildPreciseQuery,
  cnkiUrl,
  CNKI_CROSSIDS,
  CNKI_EXPRESSION_MAX_LENGTH,
  extractCnkiAnchor,
  quoteCnkiTerm,
} from "./cnki-query";

describe("quoteCnkiTerm", () => {
  it("普通中文词不加引号", () => {
    expect(quoteCnkiTerm("运动手环")).toBe("运动手环");
  });

  it("含空格/特殊符号时加半角单引号", () => {
    expect(quoteCnkiTerm("STM32 microcontroller")).toBe("'STM32 microcontroller'");
    expect(quoteCnkiTerm("8-姜酚")).toBe("'8-姜酚'");
  });

  it("词里已有单引号时改用双引号", () => {
    expect(quoteCnkiTerm("it's rag")).toBe('"it\'s rag"');
  });
});

describe("extractCnkiAnchor", () => {
  it("识别带数字的型号锚点", () => {
    expect(extractCnkiAnchor("STM32微控制器")).toBe("STM32");
  });

  it("纯英文单词可作为锚点", () => {
    expect(extractCnkiAnchor("BERT")).toBe("BERT");
  });

  it("中文长词不识别为锚点", () => {
    expect(extractCnkiAnchor("运动手环设计")).toBeNull();
  });
});

describe("buildPreciseQuery", () => {
  it("有技术锚点时用篇关摘：锚点 * (概念1 + 概念2)", () => {
    const query = buildPreciseQuery([
      "STM32微控制器",
      "运动手环设计",
      "智能穿戴设备",
      "嵌入式系统实现",
    ]);

    expect(query).toEqual({
      expression: "STM32 * (运动手环设计 + 智能穿戴设备)",
      field: "TKA",
      anchor: "STM32",
      terms: ["STM32", "运动手环设计", "智能穿戴设备"],
    });
  });

  it("没有锚点时退化为宽泛检索", () => {
    const query = buildPreciseQuery(["运动手环", "低功耗设计"]);

    expect(query.field).toBe("SU");
    expect(query.expression).toBe("运动手环 + 低功耗设计");
    expect(query.anchor).toBeNull();
    expect(query.terms).toEqual(["运动手环", "低功耗设计"]);
  });

  it("含特殊符号的概念词会被加半角引号", () => {
    const query = buildPreciseQuery(["STM32微控制器", "运动手环设计", "8-姜酚"]);

    expect(query.expression).toBe("STM32 * (运动手环设计 + '8-姜酚')");
  });
});

describe("buildBalancedQuery", () => {
  it("全部关键词或运算且不超过 120 字符、按整词截断", () => {
    const terms = Array.from({ length: 12 }, (_, index) => `关键词${index}一二三四五六`);
    const query = buildBalancedQuery(terms);

    expect(query.field).toBe("SU");
    expect(query.expression.length).toBeLessThanOrEqual(CNKI_EXPRESSION_MAX_LENGTH);
    const parts = query.expression.split(" + ");
    expect(parts.length).toBeLessThan(terms.length);
    expect(terms).toContain(parts[parts.length - 1]);
    // 词条用于界面逐词复制，数量应与检索式里的词一致（原始词、不带引号）
    expect(query.terms).toHaveLength(parts.length);
    expect(query.terms.length).toBeGreaterThan(0);
  });
});

describe("buildCnkiQueries", () => {
  it("无锚点时去重后只保留主题或运算一档", () => {
    const options = buildCnkiQueries(["运动手环", "低功耗设计"]);

    expect(options).toHaveLength(1);
    expect(options[0].id).toBe("precise");
    expect(options[0].label).toContain("主题·或运算");
  });

  it("有锚点时精确档在前，宽泛档随后", () => {
    const options = buildCnkiQueries(["STM32微控制器", "运动手环设计", "智能穿戴设备"]);

    expect(options[0].id).toBe("precise");
    expect(options[0].field).toBe("TKA");
    expect(options[1].id).toBe("balanced");
    expect(options[1].field).toBe("SU");
  });

  it("子维度检索式生成独立档位并去重", () => {
    const options = buildCnkiQueries(
      ["多智能体协作", "任务编排"],
      ["multi-agent task orchestration", "multi-agent task orchestration", "multi-agent scheduling"],
    );

    const subtopics = options.filter((option) => option.id.startsWith("subtopic-"));
    expect(subtopics).toHaveLength(2);
    // 含连字符的词按知网规则加半角引号
    expect(subtopics[0].expression).toBe("'multi-agent' + task + orchestration");
    expect(subtopics[0].label).toBe("子维度 1");
  });
});

describe("cnkiUrl", () => {
  it("按检索项拼 korder 参数并带上学术库 crossids", () => {
    const url = cnkiUrl({ expression: "STM32 * (运动手环设计 + 智能穿戴设备)", field: "TKA" });

    expect(url).toBe(
      `https://kns.cnki.net/kns8s/defaultresult/index?korder=TKA&kw=${encodeURIComponent(
        "STM32 * (运动手环设计 + 智能穿戴设备)",
      )}&crossids=${CNKI_CROSSIDS}`,
    );
  });
});
