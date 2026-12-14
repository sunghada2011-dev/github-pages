
'use strict';

const BOOK_INDEX_URL = './words/index.json';

const bookListEl = document.getElementById('book-list');
const statusEl = document.getElementById('status');
const viewEl = document.getElementById('vocabulary-view');
const quizEl = document.getElementById('quiz-area');

let bookFiles = [];
let loadedBooks = new Map();
let quizQueue = [];
let currentQuestion = null;
let currentDirection = 'en-ko';
let completedCount = 0;
let totalCount = 0;
let awaitingNext = false;
let includeExtrasInQuiz = false;

function setStatus(message) {
  statusEl.textContent = message;
}

function displayName(filename) {
  return filename;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

async function loadBookIndex() {
  setStatus('단어장 목록을 불러오는 중...');
  bookListEl.textContent = '목록을 불러오는 중...';

  try {
    const response = await fetch(BOOK_INDEX_URL, { cache: 'no-store' });
    if (!response.ok) throw new Error(`목록 파일을 읽지 못했습니다 (${response.status}).`);

    const files = await response.json();

    if (!Array.isArray(files) || !files.every(x => typeof x === 'string' && x.endsWith('.json'))) {
      throw new Error('words/index.json은 JSON 문자열 배열이어야 합니다.');
    }

    bookFiles = files;
    renderBookChoices();
    setStatus(`${bookFiles.length}개의 단어장을 찾았습니다.`);
  } catch (error) {
    bookListEl.innerHTML = `<p id="error">${escapeHtml(error.message)}<br>words/index.json 파일과 경로를 확인하세요.</p>`;
    setStatus('단어장 목록을 불러오지 못했습니다.');
  }
}

function renderBookChoices() {
  if (!bookFiles.length) {
    bookListEl.textContent = '등록된 단어장이 없습니다.';
    return;
  }

  bookListEl.innerHTML = `<div class="book-options">${
    bookFiles.map((file, index) => `
      <label><input type="checkbox" class="book-check" value="${escapeHtml(file)}" id="book-${index}">
      ${escapeHtml(displayName(file))}</label>`).join('')
  }</div>`;
}

function selectedFiles() {
  return [...document.querySelectorAll('.book-check:checked')].map(input => input.value);
}

async function loadBook(filename) {
  if (loadedBooks.has(filename)) return loadedBooks.get(filename);

  const response = await fetch(`./words/${encodeURIComponent(filename)}`);

  if (!response.ok) throw new Error(`${filename}을(를) 불러오지 못했습니다 (${response.status}).`);

  const data = await response.json();

  if (!data || Array.isArray(data) || typeof data !== 'object') {
    throw new Error(`${filename}: 최상위 구조는 객체여야 합니다.`);
  }

  loadedBooks.set(filename, data);
  return data;
}

function getWordRecords(bookData, filename) {
  const records = [];

  for (const [root, words] of Object.entries(bookData)) {
    if (!words || typeof words !== 'object' || Array.isArray(words)) continue;

    for (const [word, value] of Object.entries(words)) {
      if (!Array.isArray(value) || value.length < 2) {
        console.warn(`잘못된 단어 데이터: ${filename} / ${root} / ${word}`);
        continue;
      }

      const meaning = value[0] ?? '';
      const pronunciation = value[1] ?? '';
      const third = value[2] ?? {};

      let extras = {};

      if (third && typeof third === 'object' && !Array.isArray(third)) {
        extras = third['부가표현'] && typeof third['부가표현'] === 'object'
          ? third['부가표현'] : third;
      }

      if (Array.isArray(third)) extras = {};

      records.push({
        id: `${filename}::${root}::${word}`,
        filename,
        bookName: displayName(filename),
        root,
        word,
        meaning: String(meaning),
        pronunciation: String(pronunciation),
        extras: Object.entries(extras || {}).map(([en, ko]) => ({
          en: String(en),
          ko: String(ko)
        }))
      });
    }
  }

  return records;
}

async function getSelectedRecords() {
  const files = selectedFiles();

  if (!files.length) throw new Error('먼저 단어장을 하나 이상 선택하세요.');

  const results = await Promise.all(files.map(async filename => {
    const data = await loadBook(filename);
    return getWordRecords(data, filename);
  }));

  return results.flat();
}

function renderTable(records) {
  if (!records.length) {
    viewEl.innerHTML = '<p>표시할 단어가 없습니다.</p>';
    return;
  }

  const byBook = new Map();

  for (const record of records) {
    if (!byBook.has(record.bookName)) byBook.set(record.bookName, new Map());

    const roots = byBook.get(record.bookName);

    if (!roots.has(record.root)) roots.set(record.root, []);

    roots.get(record.root).push(record);
  }

  let html = '';

  for (const [bookName, roots] of byBook) {
    html += `<h3>${escapeHtml(bookName)}</h3>`;
    html += '<table><thead><tr><th>영어</th><th>발음</th><th>한국어</th><th>부가표현</th></tr></thead><tbody>';

    for (const [root, words] of roots) {
      html += `<tr><th colspan="4">${escapeHtml(root)}</th></tr>`;

      for (const item of words) {
        const extras = item.extras.length
          ? `<ul class="extra-list">${item.extras.map(x => `<li>${escapeHtml(x.en)} — ${escapeHtml(x.ko)}</li>`).join('')}</ul>`
          : '<span class="muted">—</span>';

        html += `<tr>
          <td>${escapeHtml(item.word)}</td>
          <td>${escapeHtml(item.pronunciation)}</td>
          <td>${escapeHtml(item.meaning)}</td>
          <td>${extras}</td>
        </tr>`;
      }
    }

    html += '</tbody></table>';
  }

  viewEl.innerHTML = html;
}

function normalizeAnswer(value) {
  return String(value).trim().toLocaleLowerCase().replace(/\s+/g, ' ');
}

// 정답 판정
function acceptedAnswers(expected, direction, userAnswer) {
  const fullAnswer = normalizeAnswer(expected);

  // 영어 → 한국어
  if (direction === 'en-ko') {

    // 원래 정답을 쉼표와 세미콜론으로 분리
    const expectedParts = String(expected)
      .split(/[,，;；]/)
      .map(normalizeAnswer)
      .filter(Boolean);

    // 입력한 답을 쉼표로 분리
    const userParts = String(userAnswer)
      .split(/[,，]/)
      .map(normalizeAnswer)
      .filter(Boolean);

    // 빈 답안은 오답
    if (userParts.length === 0) return false;

    // 중복된 표현은 오답
    if (new Set(userParts).size !== userParts.length) return false;

    // 입력한 모든 표현이 원래 정답에 포함되어 있는지 확인
    return userParts.every(part => expectedParts.includes(part));
  }

  // 한국어 → 영어: 기존 방식 유지
  return normalizeAnswer(userAnswer) === fullAnswer;
}

function makeQuestion(record, direction) {

  // 체크박스 선택 여부에 따라 부가표현 출제
  const extras = includeExtrasInQuiz
    ? record.extras.map(extra => ({
        prompt: direction === 'en-ko' ? extra.en : extra.ko,
        answer: direction === 'en-ko' ? extra.ko : extra.en,
        kind: '부가표현'
      }))
    : [];

  return {
    record,
    direction,
    prompt: direction === 'en-ko' ? record.word : record.meaning,
    pronunciation: direction === 'en-ko' ? record.pronunciation : '',
    mainAnswer: direction === 'en-ko' ? record.meaning : record.word,
    extras,
    fields: []
  };
}

function startQuiz(records) {
  if (!records.length) throw new Error('테스트할 단어가 없습니다.');

  currentDirection = document.getElementById('direction').value;

  // 부가표현 포함 여부 저장
  includeExtrasInQuiz =
    document.getElementById('include-extras')?.checked ?? false;

  // Fisher-Yates shuffle: 매 회차의 최초 순서는 무작위.
  quizQueue = [...records];

  for (let i = quizQueue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [quizQueue[i], quizQueue[j]] = [quizQueue[j], quizQueue[i]];
  }

  totalCount = records.length;
  completedCount = 0;
  awaitingNext = false;

  showNextQuestion();
}

function remainingText() {
  return `남은 기본 단어: ${Math.max(0, totalCount - completedCount)} / ${totalCount}`;
}

function showNextQuestion() {
  if (!quizQueue.length) {
    currentQuestion = null;
    quizEl.innerHTML = `<p><strong>테스트 완료!</strong></p><p>${completedCount}개 단어를 모두 확인했습니다.</p>`;
    return;
  }

  const record = quizQueue.shift();

  currentQuestion = makeQuestion(record, currentDirection);
  awaitingNext = false;

  renderQuestion();
}

function renderQuestion() {
  const q = currentQuestion;

  const rows = [
    { prompt: q.prompt, answer: q.mainAnswer, isMain: true },
    ...q.extras.map(extra => ({
      prompt: extra.prompt,
      answer: extra.answer,
      isMain: false
    }))
  ];

  let html = `<div class="quiz-card">
    <p class="muted">${escapeHtml(q.record.bookName)} / ${escapeHtml(q.record.root)}</p>
    <p>${escapeHtml(remainingText())}</p>
    <div class="quiz-prompt">${escapeHtml(q.prompt)}</div>
    ${q.pronunciation ? `<div class="quiz-pronunciation">${escapeHtml(q.pronunciation)}</div>` : ''}
    <form id="answer-form" autocomplete="off">`;

  rows.forEach((row, index) => {
    html += `<div class="answer-row">
      <label for="answer-${index}">${row.isMain ? '기본 단어' : `부가표현 ${index}`}: ${row.isMain ? '' : escapeHtml(row.prompt)}</label>
      <input id="answer-${index}" data-index="${index}" type="text" spellcheck="false" required>
    </div>`;
  });

  html += `<button type="submit">제출</button></form>
    <div id="answer-feedback" class="feedback"></div></div>`;

  quizEl.innerHTML = html;

  const inputs = [...quizEl.querySelectorAll('input')];

  inputs.forEach((input, index) => {
    input.addEventListener('keydown', event => {
      if (event.key === 'Tab' && !event.shiftKey) {
        // 기본 Tab 이동을 사용하되 마지막 입력칸에서는 제출 버튼으로 이동.
        // 입력칸이 여러 개일 때는 다음 부가표현 입력칸으로 자연스럽게 이동.
      }
    });
  });

  document.getElementById('answer-form').addEventListener('submit', event => {
    event.preventDefault();
    gradeAnswers(rows);
  });

  inputs[0]?.focus();
}

function gradeAnswers(rows) {
  if (awaitingNext) return;

  const inputs = [...quizEl.querySelectorAll('input')];

  const results = rows.map((row, index) => {
    const user = inputs[index].value;

    const correct = acceptedAnswers(
      row.answer,
      currentDirection,
      user
    );

    return { ...row, user, correct };
  });

  const feedback = document.getElementById('answer-feedback');

  feedback.innerHTML = results.map((result, index) => `
      <div class="${result.correct ? 'correct' : 'incorrect'}">
          ${result.correct ? '정답' : '오답'} — ${result.isMain ? '기본 단어' : `부가표현 ${index}`}:
          입력: ${escapeHtml(result.user || '(빈 답)')} / 정답: ${escapeHtml(result.answer)}
      </div>
  `).join('');

  inputs.forEach(input => input.disabled = true);

  const form = document.getElementById('answer-form');

  const nextButton = document.createElement('button');
  nextButton.type = 'button';
  nextButton.textContent = quizQueue.length ? '다음 단어' : '결과 확인';

  const allCorrect = results.every(result => result.correct);

  nextButton.addEventListener('click', () => {
    if (allCorrect) completedCount++;
    showNextQuestion();
  });

  form.appendChild(nextButton);

  awaitingNext = true;

  // 오답 단어를 현재 라운드의 맨 뒤에 넣는다.
  // 따라서 다른 미출제 단어가 모두 나온 뒤에 다시 출제된다.
  if (results.some(result => !result.correct)) {
    quizQueue.push(currentQuestion.record);
  }

  const remaining = document.createElement('p');
  remaining.className = 'muted';
  remaining.textContent = `현재 대기 중: ${quizQueue.length}개 단어`;

  feedback.appendChild(remaining);
}

document.getElementById('refresh-books').addEventListener('click', () => {
  loadedBooks.clear();
  loadBookIndex();
});

document.getElementById('select-all').addEventListener('click', () => {
  document.querySelectorAll('.book-check').forEach(input => input.checked = true);
});

document.getElementById('select-none').addEventListener('click', () => {
  document.querySelectorAll('.book-check').forEach(input => input.checked = false);
});

let booksVisible = false;

document.getElementById('show-books').addEventListener('click', async () => {
  if (booksVisible) {
    viewEl.innerHTML = '';
    booksVisible = false;
    setStatus('단어장을 숨겼습니다.');
    return;
  }

  try {
    const records = await getSelectedRecords();

    renderTable(records);

    booksVisible = true;
    setStatus(`${records.length}개 단어를 표시했습니다.`);
  } catch (error) {
    viewEl.innerHTML = `<p id="error">${escapeHtml(error.message)}</p>`;
  }
});

document.getElementById('start-quiz').addEventListener('click', async () => {
  try {
    const records = await getSelectedRecords();

    startQuiz(records);

    setStatus(`${records.length}개 단어로 테스트를 시작했습니다.`);
  } catch (error) {
    quizEl.innerHTML = `<p id="error">${escapeHtml(error.message)}</p>`;
  }
});

loadBookIndex();
