import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  eslintPluginPrettierRecommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    // 管理画面のブラウザで動く JavaScript。
    files: ['src/services/admin/assets/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: Object.fromEntries(
        [
          'CSS',
          'DOMParser',
          'Event',
          'FormData',
          'HTMLDetailsElement',
          'HTMLElement',
          'HTMLFormElement',
          'HTMLTextAreaElement',
          'URL',
          'URLSearchParams',
          'document',
          'fetch',
          'window',
        ].map((name) => [name, 'readonly'])
      ),
    },
  },
  {
    files: ['test/**/*.cjs', 'scripts/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        Buffer: 'readonly',
        require: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  }
);
