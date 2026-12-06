import {
  BUDGET_THRESHOLD_RULES,
  budgetDisplayName,
  budgetFileSchema,
  budgetNeedsUpdate,
  budgetPath,
  generateContractSchemas,
  buildBudget,
  projectIdFromBudgetDisplayName,
  buildBudgetFile,
  toMoney,
} from './budget';

// A synthetic 12-digit project number, built so no literal project number appears in the repository.
const PROJECT_NUMBER = String(10 ** 11 + 1);

describe('toMoney (google.type.Money: units int64 string, nanos with the sign of units)', () => {
  it.each([
    [500, { currencyCode: 'EUR', units: '500', nanos: 0 }],
    [12.34, { currencyCode: 'EUR', units: '12', nanos: 340000000 }],
    [0.1, { currencyCode: 'EUR', units: '0', nanos: 100000000 }],
    [1234567.89, { currencyCode: 'EUR', units: '1234567', nanos: 890000000 }],
  ])('%s', (amount, money) => {
    expect(toMoney(amount, 'EUR')).toEqual(money);
  });

  it('refuses a negative or non-finite amount (a budget amount is never negative)', () => {
    expect(() => toMoney(-1, 'EUR')).toThrow('amount');
    expect(() => toMoney(Number.NaN, 'EUR')).toThrow('amount');
  });
});

describe('budgetDisplayName', () => {
  it('names the project and stays within the 60 characters of the API', () => {
    expect(budgetDisplayName('demo-project-001')).toBe(
      'gcp-spend-protection demo-project-001',
    );
    expect(budgetDisplayName('p'.repeat(80)).length).toBe(60);
  });
});

describe('buildBudget', () => {
  it('scopes one project, monthly, with 50/90/100/150 % actual and 100 % forecast, and the Pub/Sub topic', () => {
    expect(
      buildBudget({
        projectId: 'demo-project-001',
        projectNumber: PROJECT_NUMBER,
        amount: 500,
        currency: 'EUR',
        topic: 'projects/demo-project-001/topics/spend-budgets',
      }),
    ).toEqual({
      displayName: 'gcp-spend-protection demo-project-001',
      budgetFilter: {
        projects: [`projects/${PROJECT_NUMBER}`],
        creditTypesTreatment: 'INCLUDE_ALL_CREDITS',
        calendarPeriod: 'MONTH',
      },
      amount: {
        specifiedAmount: { currencyCode: 'EUR', units: '500', nanos: 0 },
      },
      thresholdRules: [
        { thresholdPercent: 0.5, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 0.9, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.0, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.5, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.0, spendBasis: 'FORECASTED_SPEND' },
      ],
      notificationsRule: {
        pubsubTopic: 'projects/demo-project-001/topics/spend-budgets',
        schemaVersion: '1.0',
      },
    });
  });

  it('falls back to the project id when gcp-core does not know the number, and omits an absent topic', () => {
    const b = buildBudget({
      projectId: 'demo-project-001',
      amount: 10,
      currency: 'USD',
    });
    expect(b.budgetFilter.projects).toEqual(['projects/demo-project-001']);
    expect(b.notificationsRule).toBeUndefined();
  });

  it('exposes the threshold rules once, for the budget and the budget file', () => {
    expect(BUDGET_THRESHOLD_RULES).toHaveLength(5);
  });
});

describe('budgetNeedsUpdate', () => {
  const desired = buildBudget({
    projectId: 'demo-project-001',
    amount: 500,
    currency: 'EUR',
    topic: 'projects/demo-project-001/topics/spend-budgets',
  });

  it('is false for the same budget as read back (name, etag and output-only fields ignored)', () => {
    expect(
      budgetNeedsUpdate(desired, {
        ...desired,
        name: 'billingAccounts/000000-000000-000000/budgets/b1',
        etag: 'e1',
        notificationsRule: {
          ...desired.notificationsRule!,
          disableDefaultIamRecipients: false,
        },
      }),
    ).toBe(false);
  });

  it.each([
    [
      'amount',
      {
        amount: {
          specifiedAmount: { currencyCode: 'EUR', units: '600', nanos: 0 },
        },
      },
    ],
    ['thresholds', { thresholdRules: [] }],
    [
      'scope',
      {
        budgetFilter: {
          ...desired.budgetFilter,
          projects: ['projects/demo-project-002'],
        },
      },
    ],
    ['topic', { notificationsRule: undefined }],
  ])('is true when the %s differs', (_label, change) => {
    expect(budgetNeedsUpdate(desired, { ...desired, ...change })).toBe(true);
  });
});

describe('budget file (gitops mode)', () => {
  it('holds the same budget in a reviewable, schema-validated form', () => {
    const file = buildBudgetFile({
      projectId: 'demo-project-001',
      projectNumber: PROJECT_NUMBER,
      amount: 12.5,
      currency: 'EUR',
      topic: 'projects/demo-project-001/topics/spend-budgets',
    });
    expect(file).toEqual({
      schemaVersion: 1,
      projectId: 'demo-project-001',
      projectNumber: PROJECT_NUMBER,
      displayName: 'gcp-spend-protection demo-project-001',
      currencyCode: 'EUR',
      amount: { units: '12', nanos: 500000000 },
      thresholdRules: [
        { thresholdPercent: 0.5, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 0.9, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.0, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.5, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1.0, spendBasis: 'FORECASTED_SPEND' },
      ],
      pubsubTopic: 'projects/demo-project-001/topics/spend-budgets',
    });
    expect(budgetFileSchema.safeParse(file).success).toBe(true);
  });

  it('rejects a file with an unknown field or a malformed project id', () => {
    const file = buildBudgetFile({
      projectId: 'demo-project-001',
      amount: 1,
      currency: 'EUR',
    });
    expect(budgetFileSchema.safeParse({ ...file, extra: 1 }).success).toBe(
      false,
    );
    expect(
      budgetFileSchema.safeParse({ ...file, projectId: '../etc' }).success,
    ).toBe(false);
  });

  it('places the file with the configured template, refusing a project id that is not one', () => {
    expect(
      budgetPath('gcp-spend-budgets/{projectId}.json', 'demo-project-001'),
    ).toBe('gcp-spend-budgets/demo-project-001.json');
    expect(() => budgetPath('b/{projectId}.json', '../x')).toThrow(
      'project id',
    );
  });
});

describe('generateContractSchemas', () => {
  it('emits the budget file JSON Schema (draft 2020-12), closed to unknown fields, deterministic', () => {
    const files = generateContractSchemas();
    expect(Object.keys(files)).toEqual(['budget-file.schema.json']);
    const schema = JSON.parse(files['budget-file.schema.json']);
    expect(schema).toMatchObject({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: expect.stringContaining('/schemas/v1/budget-file.schema.json'),
      type: 'object',
      additionalProperties: false,
    });
    expect(schema.required).toEqual(
      expect.arrayContaining(['schemaVersion', 'projectId', 'amount']),
    );
    expect(generateContractSchemas()).toEqual(files);
  });
});

describe('projectIdFromBudgetDisplayName (inverse of budgetDisplayName)', () => {
  it('reads the project id back from the display name the plugin writes', () => {
    expect(
      projectIdFromBudgetDisplayName(budgetDisplayName('demo-project-001')),
    ).toBe('demo-project-001');
    const longest = `a${'b'.repeat(28)}c`;
    expect(projectIdFromBudgetDisplayName(budgetDisplayName(longest))).toBe(
      longest,
    );
  });

  it.each([
    undefined,
    '',
    'demo-project-001',
    'spend-protection demo-project-001',
    'gcp-spend-protection ',
    'gcp-spend-protection Demo-Project',
    'gcp-spend-protection demo-project-001 extra',
    'gcp-spend-protection ../etc',
  ])('ignores %p (not a name this plugin writes)', name => {
    expect(projectIdFromBudgetDisplayName(name)).toBeUndefined();
  });
});
