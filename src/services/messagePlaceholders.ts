/** 通知本文で使えるプレースホルダー。sample は、管理画面のプレビューに表示する値。 */
export type PlaceholderDefinition = { label: string; sample: string };

/** 練習連絡で使えるキーの一覧。本文の検証、送信時の値、管理画面の表示は、すべてここを参照する。 */
export const PRACTICE_PLACEHOLDERS = {
  accessText: { label: 'アクセス', sample: '○○駅から徒歩5分' },
  dateLabel: { label: '日付', sample: '8/15(土)' },
  notionUrl: { label: 'Notion URL', sample: 'https://notion.so/0123456789abcdef0123456789abcdef' },
  pageId: { label: 'ページID', sample: '0123456789abcdef0123456789abcdef' },
  placeNames: { label: '施設名', sample: '市民文化センター' },
  placeText: { label: '場所', sample: '市民文化センター\n練習室A\n○○駅から徒歩5分' },
  programText: { label: '練習内容', sample: '基礎合奏・演奏会曲' },
  publicityNotice: { label: '情宣案内', sample: '＊渉外（佐藤）' },
  publicityText: { label: '情宣担当', sample: '佐藤' },
  room: { label: '部屋', sample: '練習室A' },
  teachersNotice: { label: '先生案内', sample: '＊山田先生がいらっしゃいます。' },
  teachersText: { label: '先生名', sample: '山田先生' },
  timeText: { label: '時間', sample: '18:00〜21:00' },
  title: { label: 'タイトル', sample: '合奏練習' },
  ttText: {
    label: 'TT',
    sample: '基礎合奏・演奏会曲\n＊山田先生がいらっしゃいます。\n＊渉外（佐藤）',
  },
} as const satisfies Record<string, PlaceholderDefinition>;

export type PracticePlaceholder = keyof typeof PRACTICE_PLACEHOLDERS;

export const COUNTDOWN_PLACEHOLDERS = {
  title: { label: 'イベント名', sample: '第12回定期演奏会' },
  days: { label: '残り日数', sample: '8' },
} as const satisfies Record<string, PlaceholderDefinition>;
