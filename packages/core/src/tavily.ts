import { tavily, type TavilyClient } from '@tavily/core';
import { isNil, type Nullable } from '@vxti/typed';

let client: TavilyClient | undefined;

/**
 * @see https://app.tavily.com/home
 */
export function getTavilyClient(): Nullable<TavilyClient> {
  if (isNil(client)) {
    const apiKey = process.env.TAVILY_API_KEY;

    if (isNil(apiKey)) return null;
    client = tavily({ apiKey });
  }

  return client;
}
