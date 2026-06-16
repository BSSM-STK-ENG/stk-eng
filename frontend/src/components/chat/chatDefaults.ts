import type { ProviderDescriptor } from '../../types/chat';

export const DEFAULT_PROVIDER_CATALOG: ProviderDescriptor[] = [
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    description: '무료 모델 라우터로 서버에서 답변합니다.',
    models: [
      {
        id: 'openai/gpt-oss-20b:free',
        name: 'GPT OSS 20B Free',
        provider: 'openrouter',
        recommended: true,
        description: '근거 답변 품질을 우선하는 무료 모델입니다.',
      },
      {
        id: 'google/gemma-4-26b-a4b-it:free',
        name: 'Gemma 4 26B Free',
        provider: 'openrouter',
        description: '무료 fallback 모델입니다.',
      },
      {
        id: 'liquid/lfm-2.5-1.2b-instruct:free',
        name: 'LFM 2.5 1.2B Free',
        provider: 'openrouter',
        description: '빠른 fallback 모델입니다.',
      },
      {
        id: 'openrouter/free',
        name: 'OpenRouter Free Router',
        provider: 'openrouter',
        description: '무료 모델 자동 라우터입니다.',
      },
    ],
  },
  {
    provider: 'gemma',
    label: 'Gemma 4',
    description: 'API 키 없이 브라우저에서 내장 Gemma 4를 실행합니다.',
    models: [
      {
        id: 'gemma4',
        name: 'Gemma 4',
        provider: 'gemma',
        recommended: true,
        description: 'API 키 없이 브라우저에서 실행되는 기본 모델',
      },
    ],
  },
];

export function getFallbackProvider(provider: string): ProviderDescriptor {
  const match = DEFAULT_PROVIDER_CATALOG.find((item) => item.provider === provider);
  return (
    match ?? {
      provider,
      label: provider,
      description: '등록된 모델 카탈로그가 없습니다.',
      models: [],
    }
  );
}

export function getFallbackProviderModels(provider: string) {
  return getFallbackProvider(provider).models;
}
