interface Turnstile {
  render(container: HTMLElement, options: {
    sitekey: string; action: string; appearance: 'interaction-only'; language: string;
    callback(token: string): void; 'expired-callback'(): void; 'error-callback'(): void;
  }): string;
  remove(id: string): void;
}
let loading: Promise<Turnstile> | undefined;

export function smokeTurnstile(): Promise<Turnstile> {
  if (loading) return loading;
  loading = new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const failure = () => { clearTimeout(timer); script.remove(); reject(new Error('Turnstile 無法載入')); };
    const timer = setTimeout(failure, 10000);
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => {
      const api = (window as Window & { turnstile?: Turnstile }).turnstile;
      if (!api) { failure(); return; }
      clearTimeout(timer); resolve(api);
    };
    script.onerror = failure;
    document.head.append(script);
  }).catch(error => { loading = undefined; throw error; });
  return loading;
}
