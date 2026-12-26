/** Something moved while we waited for a lock. change() undoes this try and runs it again from the start. */
export const tryAgain = () => Object.assign(new Error('changed while waiting'), { code: '40001' });
