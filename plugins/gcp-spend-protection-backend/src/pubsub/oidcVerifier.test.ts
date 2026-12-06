import { createOidcVerifier, TokenPayload } from './oidcVerifier';

const AUDIENCE =
  'https://backstage.example.com/api/gcp-spend-protection/v1/pubsub/budget';
const SA = 'push-invoker@example.iam.gserviceaccount.test';

const good: TokenPayload = {
  aud: AUDIENCE,
  email: SA,
  email_verified: true,
  iss: 'https://accounts.google.com',
};

function verifierWith(payload: TokenPayload | Error) {
  const calls: Array<{ idToken: string; audience: string }> = [];
  const client = {
    async verifyIdToken(opts: { idToken: string; audience: string }) {
      calls.push(opts);
      if (payload instanceof Error) throw payload;
      return { getPayload: () => payload };
    },
  };
  return {
    calls,
    verify: createOidcVerifier({
      audience: AUDIENCE,
      serviceAccountEmail: SA,
      client,
    }),
  };
}

describe('createOidcVerifier', () => {
  it('accepts a signed token with the configured audience and e-mail, and passes the audience to the library', async () => {
    const { verify, calls } = verifierWith(good);
    await expect(verify('Bearer abc.def.ghi')).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ idToken: 'abc.def.ghi', audience: AUDIENCE }]);
  });

  it('accepts the issuer without scheme too', async () => {
    const { verify } = verifierWith({ ...good, iss: 'accounts.google.com' });
    await expect(verify('Bearer t')).resolves.toEqual({ ok: true });
  });

  it('compares the e-mail case-insensitively', async () => {
    const { verify } = verifierWith({ ...good, email: SA.toUpperCase() });
    await expect(verify('Bearer t')).resolves.toEqual({ ok: true });
  });

  it.each([
    [undefined, 'missing_token'],
    ['', 'missing_token'],
    ['Basic abc', 'missing_token'],
    ['Bearer ', 'missing_token'],
  ])(
    'refuses the header %p (%s) without calling the library',
    async (header, reason) => {
      const { verify, calls } = verifierWith(good);
      await expect(verify(header)).resolves.toEqual({ ok: false, reason });
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    [
      { ...good, email: 'other@example.iam.gserviceaccount.test' },
      'wrong_email',
    ],
    [{ ...good, email: undefined }, 'wrong_email'],
    [{ ...good, email_verified: false }, 'email_not_verified'],
    [{ ...good, iss: 'https://evil.example.com' }, 'wrong_issuer'],
    [{ ...good, aud: 'https://other.example.com' }, 'wrong_audience'],
  ])('refuses %p as %s', async (payload, reason) => {
    const { verify } = verifierWith(payload as TokenPayload);
    await expect(verify('Bearer t')).resolves.toEqual({ ok: false, reason });
  });

  it('refuses a token the library rejects (signature, expiry), without leaking the error', async () => {
    const { verify } = verifierWith(
      new Error('Token used too late, 123 > 100: {"secret":"x"}'),
    );
    await expect(verify('Bearer t')).resolves.toEqual({
      ok: false,
      reason: 'invalid_token',
    });
  });
});
