/** The same rule as the server. Nothing typed is fine: a UPI ID is optional. */
export const upiProblem = (v: string) => (v.trim() && !/^[a-z0-9._-]{2,100}@[a-z][a-z0-9]{1,63}$/i.test(v.trim()) ? 'This should look like name@bank' : undefined);
