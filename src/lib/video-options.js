'use strict';

// One schema for the editor, draft, submitted task and generated prompt.
// Selectable fields use an empty string when their switch is off.
const fields = [
  {key:'subtitles', label:'字幕', hint:'为人物对白添加同步字幕',
    yes:'开启；有对白时添加与对白同步的字幕，不额外编写台词。',
    no:'关闭；画面中不得叠加对白字幕或解说字幕。'},
  {key:'bgm', label:'背景音乐（BGM）', hint:'不影响对白、环境声和音效',
    yes:'开启；使用符合场景的背景音乐，不遮盖对白和环境声。',
    no:'关闭；不添加背景音乐，保留提示词要求的对白、环境声和音效。'},
  {key:'language', label:'人物语言', hint:'选“自动”时，优先使用提示词指定的语言',
    initial:'自动',
    auto:'自动；优先使用提示词指定的语言，未指定时根据对白和场景选择。无对白时不要新增台词。',
    choices:['自动','中文（普通话）','粤语','日语','英语','韩语','法语','德语','西班牙语','意大利语','葡萄牙语','俄语','阿拉伯语','泰语','越南语','印地语','印度尼西亚语'],
    no:'遵循用户提示词中的语言要求；不额外指定语言或添加对白。'},
];

function normalize(raw) {
  const values = {};
  for (const {key,choices,initial} of fields) {
    const value = raw?.[key] === undefined ? initial : raw[key];
    values[key] = choices ? (choices.includes(value) ? value : '') : value === true;
  }
  return values;
}

// v1 persisted the old all-off default even when the editor was untouched.
// From v2 on an empty language is an explicit choice. Job history is never migrated.
function fromDraft(raw, version) {
  const values = normalize(raw);
  if (Number(version || 1) < 2 && raw?.language === '' && !values.subtitles && !values.bgm) {
    values.language = '自动';
  }
  return values;
}

function promptLines(raw) {
  if (!raw) return [];
  const values = normalize(raw);
  return fields.map(({key,label,choices,yes,no,auto}) => {
    let instruction = values[key] ? yes : no;
    if (choices && values[key]) {
      instruction = values[key] === '自动' ? auto
        : `${values[key]}；仅在有对白时使用该语言说话，保持台词含义，不新增对白。`;
    }
    return label + '：' + instruction;
  });
}

function summary(raw) {
  const values = normalize(raw);
  return fields.map(({key,label,choices}) => label + '：' +
    (choices ? values[key] || '跟随提示词' : values[key] ? '开' : '关')).join(' · ');
}

module.exports = {fields, normalize, fromDraft, promptLines, summary};
