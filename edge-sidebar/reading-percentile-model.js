// How your reading compares with most adults: a rough, documented estimate for the Reading dashboard
// and the weekly brief. Pure; used by panel/reading.js, reading-dashboard.js and tests. Listening
// counts as reading here (an audiobook is a book read).
//
// (a) Daily time. BLS American Time Use Survey 2024: people 15+ average about 17 min a day reading for
//     personal interest. iScience (2025, ATUS 2003–2023): on a given day only about 16% read for
//     pleasure. Model: 84% read 0 min on a day; the readers' minutes are lognormal with a median of
//     45 min, its spread set so the population mean is 17 min (0.16 × 45 × e^(σ²/2) = 17 → σ ≈ 1.31).
//     Your percentile is where your average daily minutes falls; the 84% who read 0 sit at the middle
//     of their share (42nd), and so does under a minute a day. So 17 min a day comes out near the 88th percentile, 0 min at the 42nd.
//     A week's average set against one day's spread is generous to steady readers; it's an estimate.
// (b) Books a year. Pew Research 2016: 27% of adults read no book in a year, the median read 4, the
//     mean 12; Pew 2012: 22% of readers (≈16% of adults) read more than 20. A piecewise-linear share
//     of adults reading fewer books than you, through those points (and a tail fitted to the mean).
// Never more than "Top 1%"; nothing is said below the median (it would only discourage).
var ReadingPercentileModel = (() => {
  const SOURCES = [
    { label: "BLS American Time Use Survey 2024", url: "https://www.bls.gov/news.release/atus.nr0.htm" },
    { label: "BLS: It's Read Across America Day (2026)", url: "https://www.bls.gov/opub/ted/2026/its-read-across-america-day.htm" },
    { label: "iScience (2025): reading for pleasure, ATUS 2003–2023", url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC12496190/" },
    { label: "Pew Research (2016): Book reading", url: "https://legacy.pewresearch.org/internet/wp-content/uploads/sites/9/2016/08/PI_2016.09.01_Book-Reading_FINAL.pdf" },
  ];
  const NOTE = "Estimate. Compared with US adults: about 17 min a day reading for pleasure on average (BLS ATUS 2024), with only about 16% reading on a given day (iScience 2025); a median of 4 books a year (Pew 2016). Listening counts as reading here.";
  const ZERO_SHARE = 0.84;   // read nothing on a given day
  const READER_MEDIAN = 45;  // minutes, among those who read that day
  const POP_MEAN = 17;       // minutes a day, everyone
  const SIGMA = Math.sqrt(2 * Math.log(POP_MEAN / ((1 - ZERO_SHARE) * READER_MEDIAN)));
  const CAP = 99;

  // Standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7).
  function normCdf(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
    return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
  }

  // Percentile (0–99) for average minutes a day.
  function dailyPercentile(minutes) {
    const m = Number(minutes) || 0;
    if (m < 1) return (ZERO_SHARE * 100) / 2; // under a minute a day isn't reading that day
    const p = ZERO_SHARE + (1 - ZERO_SHARE) * normCdf((Math.log(m) - Math.log(READER_MEDIAN)) / SIGMA);
    return Math.min(CAP, p * 100);
  }

  // Share of adults reading fewer books a year than this many (no book: the middle of the 27%).
  const BOOK_POINTS = [[0, 0.27], [4, 0.5], [12, 0.74], [20, 0.84], [50, 0.96], [100, 0.99], [200, 0.999]];
  function booksPercentile(books) {
    const b = Math.max(0, Number(books) || 0);
    if (b === 0) return (BOOK_POINTS[0][1] * 100) / 2;
    for (let i = 1; i < BOOK_POINTS.length; i++) {
      const [x0, y0] = BOOK_POINTS[i - 1], [x1, y1] = BOOK_POINTS[i];
      if (b <= x1) return Math.min(CAP, (y0 + ((b - x0) / (x1 - x0)) * (y1 - y0)) * 100);
    }
    return CAP;
  }

  // Books a year: finished in the last 365 days, or that count scaled up when there's less history
  // (at least four weeks of it), said as "at this pace". → { books, pace }
  function booksPerYear(finishedTimes, since, now) {
    const year = 365 * 86400000;
    const n = (finishedTimes || []).filter((t) => t > now - year && t <= now).length;
    const span = now - (since || now);
    if (span >= year || !n) return { books: n, pace: false };
    if (span < 28 * 86400000) return { books: null, pace: true };
    return { books: Math.round((n * year) / span), pace: true };
  }

  // "Top 4%" (from the 50th percentile up; null below it).
  function topLabel(pct) {
    if (!(pct >= 50)) return null;
    return `Top ${Math.max(1, Math.round(100 - pct))}%`;
  }
  // The dashboard's line: "Top 12% of readers by daily time (est.)".
  function dailyLine(minutesPerDay) {
    const top = topLabel(dailyPercentile(minutesPerDay));
    return top ? `${top} of readers by daily time (est.)` : "";
  }
  function booksLine(perYear) {
    if (!perYear || !perYear.books) return "";
    const top = topLabel(booksPercentile(perYear.books));
    return top ? `${top} by books a year${perYear.pace ? " at this pace" : ""} (est.)` : "";
  }
  // "ahead of 9 in 10 people" for a lighter week (only when it's true: from the 90th percentile).
  function aheadOf(pct) {
    const n = Math.floor(pct / 10);
    return pct >= 90 ? `still ahead of ${Math.min(9, n)} in 10 people` : "";
  }

  return { SOURCES, NOTE, ZERO_SHARE, READER_MEDIAN, POP_MEAN, SIGMA, normCdf, dailyPercentile, booksPercentile, booksPerYear, topLabel, dailyLine, booksLine, aheadOf };
})();
if (typeof module !== "undefined") module.exports = ReadingPercentileModel;
