import { describe, expect, it } from 'vitest';
import type { ResumeProfile, SkillCategory } from '../shared/types.ts';
import { SKILLS_TAXONOMY, normalizeSkillName } from './skills-taxonomy.ts';
import {
  MAX_ANALYSIS_TEXT_LENGTH,
  MAX_CUSTOM_SKILLS,
  MAX_CUSTOM_SKILL_LENGTH,
  analyzeJobMatch,
  extractSkillsFromText,
} from './matcher.ts';

function makeResume(skills: string[], customSkills: string[] = []): ResumeProfile {
  return {
    rawText: '',
    skills,
    customSkills,
    updatedAt: 1_700_000_000_000,
  };
}

describe('SKILLS_TAXONOMY & normalizeSkillName', () => {
  it('contains 200-300 curated skills covering every SkillCategory', () => {
    expect(SKILLS_TAXONOMY.length).toBeGreaterThanOrEqual(200);
    expect(SKILLS_TAXONOMY.length).toBeLessThanOrEqual(300);

    const expectedCategories: SkillCategory[] = [
      'frontend',
      'backend',
      'mobile',
      'devops',
      'database',
      'ai_data',
      'testing',
      'tools',
      'architecture',
    ];
    const presentCategories = new Set(SKILLS_TAXONOMY.map((s) => s.category));
    for (const category of expectedCategories) {
      expect(presentCategories.has(category)).toBe(true);
    }
  });

  it('has unique ids, unique names, lowercase aliases, and no conflicting aliases', () => {
    const ids = new Set<string>();
    const names = new Set<string>();
    const aliasOwners = new Map<string, string>();

    for (const skill of SKILLS_TAXONOMY) {
      expect(ids.has(skill.id)).toBe(false);
      ids.add(skill.id);

      const lowerName = skill.name.toLowerCase();
      expect(names.has(lowerName)).toBe(false);
      names.add(lowerName);

      expect(skill.aliases).toContain(lowerName);

      for (const alias of skill.aliases) {
        expect(alias).toBe(alias.toLowerCase());
        const existingOwner = aliasOwners.get(alias);
        expect(existingOwner, `Duplicate alias "${alias}" on ${skill.id} and ${existingOwner}`).toBeUndefined();
        aliasOwners.set(alias, skill.id);
      }
    }
  });

  it('normalizes canonical names and aliases case-insensitively', () => {
    expect(normalizeSkillName('k8s')?.name).toBe('Kubernetes');
    expect(normalizeSkillName('TS')?.name).toBe('TypeScript');
    expect(normalizeSkillName('postgres')?.name).toBe('PostgreSQL');
    expect(normalizeSkillName('psql')?.name).toBe('PostgreSQL');
    expect(normalizeSkillName('ReactJS')?.name).toBe('React');
    expect(normalizeSkillName('nextjs')?.name).toBe('Next.js');
    expect(normalizeSkillName('NodeJS')?.name).toBe('Node.js');
    expect(normalizeSkillName('csharp')?.name).toBe('C#');
    expect(normalizeSkillName('cpp')?.name).toBe('C++');
    expect(normalizeSkillName('asp.net')?.name).toBe('.NET');
    expect(normalizeSkillName('golang')?.name).toBe('Go');
    expect(normalizeSkillName('Amazon Web Services')?.name).toBe('AWS');
    expect(normalizeSkillName('google cloud platform')?.name).toBe('GCP');
    expect(normalizeSkillName('cicd')?.name).toBe('CI/CD');
    expect(normalizeSkillName('tailwindcss')?.name).toBe('Tailwind CSS');
    expect(normalizeSkillName('large language models')?.name).toBe('LLM');
    expect(normalizeSkillName('  scikit-learn  ')?.name).toBe('scikit-learn');
    expect(normalizeSkillName('')).toBeNull();
    expect(normalizeSkillName('NonExistentFrameworkXYZ')).toBeNull();
  });
});

describe('extractSkillsFromText', () => {
  it('extracts deduplicated canonical skills from aliases', () => {
    const text =
      'Looking for TS / TypeScript, ReactJS, k8s, postgres, NodeJS, TailwindCSS, and LLMs.';
    const extracted = extractSkillsFromText(text);

    expect(extracted).toEqual([
      'TypeScript',
      'React',
      'Kubernetes',
      'PostgreSQL',
      'Node.js',
      'Tailwind CSS',
      'LLM',
    ]);
  });

  it('matches punctuation and symbol-heavy skills accurately', () => {
    const text =
      'Tech stack: C++, C#, .NET, Node.js, Next.js, Vue.js, CI/CD, F#, Objective-C, and C/C++.';
    const extracted = extractSkillsFromText(text);

    expect(extracted).toContain('C++');
    expect(extracted).toContain('C#');
    expect(extracted).toContain('.NET');
    expect(extracted).toContain('Node.js');
    expect(extracted).toContain('Next.js');
    expect(extracted).toContain('Vue.js');
    expect(extracted).toContain('CI/CD');
    expect(extracted).toContain('F#');
    expect(extracted).toContain('Objective-C');
    expect(extracted).toContain('C');
  });

  it('prefers longest match for overlapping skill names', () => {
    const text = 'Spring Boot, JavaScript, React Native, Tailwind CSS, Objective-C';
    const extracted = extractSkillsFromText(text);

    expect(extracted).toContain('Spring Boot');
    expect(extracted).not.toContain('Spring');

    expect(extracted).toContain('JavaScript');
    expect(extracted).not.toContain('Java');

    expect(extracted).toContain('React Native');
    expect(extracted).not.toContain('React');

    expect(extracted).toContain('Tailwind CSS');
    expect(extracted).not.toContain('CSS');

    expect(extracted).toContain('Objective-C');
    expect(extracted).not.toContain('C');
  });

  it('prevents false positives on substrings and common English words', () => {
    const text = `
      We build good algorithms at Google using digital workflows and NoSQL stores.
      You will respond quickly to CSS updates on example.net.
      Must have solid understanding of the rest of the codebase and less than 5 years of R&D in Phoenix, AZ.
      Experience with DOM node traversal, C-level presentations, Ctrl+C shortcuts, (c) 2026 Acme.
    `;
    const extracted = extractSkillsFromText(text);

    expect(extracted).toContain('NoSQL');
    expect(extracted).toContain('CSS');
    expect(extracted).not.toContain('Go');
    expect(extracted).not.toContain('R');
    expect(extracted).not.toContain('C');
    expect(extracted).not.toContain('Git');
    expect(extracted).not.toContain('SQL');
    expect(extracted).not.toContain('.NET');
    expect(extracted).not.toContain('Node.js');
    expect(extracted).not.toContain('Phoenix Framework');
  });

  it('does not falsely match Go, Git, Java, SQL, R, or C inside words', () => {
    const text = 'good google algorithms digital javascript nosql react css';
    const extracted = extractSkillsFromText(text);

    expect(extracted).toEqual(['JavaScript', 'NoSQL', 'React', 'CSS']);
  });
});

describe('analyzeJobMatch', () => {
  it('returns zero score and empty lists when no skills exist in job description', () => {
    const resume = makeResume(['TypeScript', 'React']);
    const result = analyzeJobMatch('We are hiring a friendly team player for general operations.', resume);

    expect(result.score).toBe(0);
    expect(result.totalJobSkills).toBe(0);
    expect(result.matchedSkills).toEqual([]);
    expect(result.missingSkills).toEqual([]);
    expect(result.spans).toEqual([]);
  });

  it('matches normalized resume aliases against job posting aliases', () => {
    const resume = makeResume(['TS', 'ReactJS', 'postgres', 'k8s']);
    const job =
      'Required: TypeScript, React, PostgreSQL, Kubernetes, and Docker. Also TS experience is valued.';

    const result = analyzeJobMatch(job, resume);

    expect(result.totalJobSkills).toBe(5);
    expect(result.matchedSkills.map((s) => s.name)).toEqual([
      'TypeScript',
      'Kubernetes',
      'PostgreSQL',
      'React',
    ]);
    expect(result.missingSkills.map((s) => s.name)).toEqual(['Docker']);

    const tsItem = result.matchedSkills.find((s) => s.name === 'TypeScript');
    expect(tsItem?.occurrences).toBe(2);
    expect(tsItem?.matchedTerms).toEqual(['TypeScript', 'TS']);
    expect(tsItem?.isPreferredOnly).toBe(false);
    expect(result.score).toBe(80);
  });

  it('supports symbol-heavy skills in matching and span offsets', () => {
    const resume = makeResume(['cpp', 'csharp', 'dotnet']);
    const job = 'Seeking engineers with C++, C#, .NET, and F# experience.';

    const result = analyzeJobMatch(job, resume);

    expect(result.matchedSkills.map((s) => s.name).sort()).toEqual(['.NET', 'C#', 'C++']);
    expect(result.missingSkills.map((s) => s.name)).toEqual(['F#']);
    expect(result.score).toBe(75);

    for (let i = 0; i < result.spans.length; i++) {
      const span = result.spans[i];
      expect(job.slice(span.start, span.end)).toBe(span.term);
      if (i > 0) {
        expect(span.start).toBeGreaterThanOrEqual(result.spans[i - 1].end);
      }
    }
  });

  it('matches user-defined custom skills using boundary-safe matching', () => {
    const resume = makeResume(['TypeScript'], ['WebGPU', 'HTMX', 'Zig']);
    const job =
      'We build 3D tools with TypeScript, WebGPU, and HTMX. Zigzag patterns do not count as Zig.';

    const result = analyzeJobMatch(job, resume);

    expect(result.matchedSkills.map((s) => s.name)).toEqual(['HTMX', 'TypeScript', 'WebGPU', 'Zig']);
    expect(result.missingSkills).toEqual([]);
    expect(result.score).toBe(100);

    const zigSpan = result.spans.find((s) => s.skillName === 'Zig');
    expect(zigSpan).toBeDefined();
    expect(job.slice(zigSpan!.start, zigSpan!.end)).toBe('Zig');
    // Only the standalone "Zig" at the end should match, not "Zigzag"
    expect(result.spans.filter((s) => s.skillName === 'Zig')).toHaveLength(1);
  });

  it('detects isPreferredOnly across sections, sentences, and parenthetical tags', () => {
    const resume = makeResume(['TypeScript', 'Docker']);
    const job = [
      'Requirements:',
      '- TypeScript and React (GraphQL is optional)',
      '- Proficiency with Python',
      '',
      'Nice to have:',
      '- Docker',
      '- Kubernetes',
      '',
      'Additional details:',
      'Experience with Playwright is a plus. Terraform is desirable. Redis is preferred. Bonus points for Kafka. Good to have: Rust.',
    ].join('\n');

    const result = analyzeJobMatch(job, resume);

    const byName = new Map(
      [...result.matchedSkills, ...result.missingSkills].map((item) => [item.name, item])
    );

    expect(byName.get('TypeScript')?.isPreferredOnly).toBe(false);
    expect(byName.get('React')?.isPreferredOnly).toBe(false);
    expect(byName.get('Python')?.isPreferredOnly).toBe(false);

    expect(byName.get('GraphQL')?.isPreferredOnly).toBe(true);
    expect(byName.get('Docker')?.isPreferredOnly).toBe(true);
    expect(byName.get('Kubernetes')?.isPreferredOnly).toBe(true);
    expect(byName.get('Playwright')?.isPreferredOnly).toBe(true);
    expect(byName.get('Terraform')?.isPreferredOnly).toBe(true);
    expect(byName.get('Redis')?.isPreferredOnly).toBe(true);
    expect(byName.get('Apache Kafka')?.isPreferredOnly).toBe(true);
    expect(byName.get('Rust')?.isPreferredOnly).toBe(true);
  });

  it('marks isPreferredOnly as false if a skill appears in both required and preferred contexts', () => {
    const resume = makeResume(['Docker']);
    const job = [
      'Requirements:',
      '- Strong Docker experience',
      '',
      'Nice to have:',
      '- Docker Swarm and Kubernetes',
    ].join('\n');

    const result = analyzeJobMatch(job, resume);
    const docker = result.matchedSkills.find((s) => s.name === 'Docker');
    const k8s = result.missingSkills.find((s) => s.name === 'Kubernetes');

    expect(docker?.occurrences).toBe(2);
    expect(docker?.isPreferredOnly).toBe(false);
    expect(k8s?.isPreferredOnly).toBe(true);
  });

  it('weights required skills at 1.0 and preferred-only skills at 0.5 in score calculation', () => {
    // 1 required matched (1.0) + 1 preferred-only missing (0.5) => 1.0 / 1.5 = 67%
    const res1 = analyzeJobMatch(
      'Required: TypeScript.\nNice to have:\n- GraphQL',
      makeResume(['TypeScript'])
    );
    expect(res1.score).toBe(67);

    // 1 required missing (1.0) + 1 preferred-only matched (0.5) => 0.5 / 1.5 = 33%
    const res2 = analyzeJobMatch(
      'Required: TypeScript.\nNice to have:\n- GraphQL',
      makeResume(['GraphQL'])
    );
    expect(res2.score).toBe(33);

    // Inline trailing tag: only GraphQL is preferred-only
    const res3 = analyzeJobMatch(
      'Required: TypeScript, React, GraphQL (nice to have).',
      makeResume(['TypeScript', 'React'])
    );
    // 2.0 / 2.5 = 80%
    expect(res3.score).toBe(80);
  });

  it('produces non-overlapping spans sorted by start offset with matched/missing statuses', () => {
    const resume = makeResume(['React', 'Node.js']);
    const job = 'Build apps with React Native, React, Node.js, and PostgreSQL.';
    const result = analyzeJobMatch(job, resume);

    expect(result.spans.length).toBe(4);
    expect(result.spans.map((s) => s.skillName)).toEqual([
      'React Native',
      'React',
      'Node.js',
      'PostgreSQL',
    ]);
    expect(result.spans.map((s) => s.status)).toEqual([
      'missing',
      'matched',
      'matched',
      'missing',
    ]);

    for (let i = 1; i < result.spans.length; i++) {
      expect(result.spans[i].start).toBeGreaterThanOrEqual(result.spans[i - 1].end);
    }
  });

  it('rejects ambiguous English prose false positives (go, express, spring, spark, swift, helm, notion, bootstrap, Series C)', () => {
    const prose = [
      'We have a strong go-to-market strategy and are ready to go live.',
      'Go live quickly and go above and beyond as you go from 0 to 1.',
      'Candidates may express interest in American Express partnerships.',
      'Join us in Spring 2026 to spark innovation with swift action at the helm.',
      'We challenge the notion of legacy tools and bootstrap a team for Series C and C-Corp growth under Option C.',
    ].join(' ');

    const extracted = extractSkillsFromText(prose);
    expect(extracted).toEqual([]);
  });

  it('still matches capitalized technical occurrences and distinguishes AWS Lambda vs Azure Functions', () => {
    const techText =
      'Stack: Go, Golang, Express, Spring, Spark, Swift, Helm, Notion, Bootstrap, AWS Lambda, Azure Functions.';
    const extracted = extractSkillsFromText(techText);

    expect(extracted).toContain('Go');
    expect(extracted).toContain('Express.js');
    expect(extracted).toContain('Spring');
    expect(extracted).toContain('Apache Spark');
    expect(extracted).toContain('Swift');
    expect(extracted).toContain('Helm');
    expect(extracted).toContain('Notion');
    expect(extracted).toContain('Bootstrap');
    expect(extracted).toContain('AWS Lambda');
    expect(extracted).toContain('Azure Functions');

    const lambdaVsAzure = analyzeJobMatch(
      'Required: AWS Lambda and Azure Functions.',
      makeResume(['AWS Lambda']),
    );
    expect(lambdaVsAzure.matchedSkills.map((s) => s.name)).toEqual(['AWS Lambda']);
    expect(lambdaVsAzure.missingSkills.map((s) => s.name)).toEqual(['Azure Functions']);
  });

  it('matches reordered custom skills reliably via deterministic cache IDs', () => {
    const job = 'We use AlphaStack, BetaFlow, and GammaGrid daily.';
    const first = analyzeJobMatch(job, makeResume([], ['AlphaStack', 'BetaFlow', 'GammaGrid']));
    const reordered = analyzeJobMatch(job, makeResume([], ['GammaGrid', 'AlphaStack', 'BetaFlow']));

    expect(first.score).toBe(100);
    expect(reordered.score).toBe(100);
    expect(reordered.matchedSkills.map((s) => s.name)).toEqual([
      'AlphaStack',
      'BetaFlow',
      'GammaGrid',
    ]);
    expect(reordered.matchedSkills.map((s) => s.id)).toEqual(
      first.matchedSkills.map((s) => s.id),
    );
  });

  it('enforces custom skill count, length, and control-character limits', () => {
    const tooLongSkill = 'X'.repeat(MAX_CUSTOM_SKILL_LENGTH + 10);
    const customSkills = Array.from(
      { length: MAX_CUSTOM_SKILLS + 20 },
      (_, idx) => `CustomTech${idx}`,
    );
    customSkills.unshift(`Clean\u0000Skill`);
    customSkills.unshift(tooLongSkill);

    const job = `Experience with CleanSkill, ${tooLongSkill}, CustomTech0, and CustomTech${MAX_CUSTOM_SKILLS + 10}.`;
    const result = analyzeJobMatch(job, makeResume([], customSkills));
    const matchedNames = result.matchedSkills.map((s) => s.name);

    expect(matchedNames).toContain('CleanSkill');
    expect(matchedNames).toContain('CustomTech0');
    expect(matchedNames).not.toContain(tooLongSkill);
    expect(matchedNames).not.toContain(`CustomTech${MAX_CUSTOM_SKILLS + 10}`);
  });

  it('truncates oversized input text safely in extractSkillsFromText and analyzeJobMatch', () => {
    const oversizedText =
      'TypeScript ' + 'a'.repeat(MAX_ANALYSIS_TEXT_LENGTH) + ' Kubernetes';

    const extracted = extractSkillsFromText(oversizedText);
    expect(extracted).toContain('TypeScript');
    expect(extracted).not.toContain('Kubernetes');

    const match = analyzeJobMatch(oversizedText, makeResume(['TypeScript', 'Kubernetes']));
    expect(match.matchedSkills.map((s) => s.name)).toEqual(['TypeScript']);
  });
});
