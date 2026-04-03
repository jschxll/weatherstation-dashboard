import { Chart, ChartConfiguration, registerables } from "chart.js";
import annotationPlugin from "chartjs-plugin-annotation";

async function loadFont() {
  const font = new FontFace(
    "BitcountPropSingle",
    "url(./fonts/BitcountPropSingle-Regular.ttf)",
  );

  await font.load();
  document.fonts.add(font);
}

loadFont();

Chart.register(annotationPlugin, ...registerables);
Chart.defaults.color = "white";

const currentHumCtx = (
  document.getElementById("currentHum") as HTMLCanvasElement
).getContext("2d");
const airPressureDiffCtx = (
  document.getElementById("airPressureDiff") as HTMLCanvasElement
).getContext("2d");
const pastDataCtx = (
  document.getElementById("last24hChart") as HTMLCanvasElement
).getContext("2d");
const solarPathCtx = (
  document.getElementById("solarPathChart") as HTMLCanvasElement
).getContext("2d");

const socket = new WebSocket(`ws://${window.location.hostname}:3001`);
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);

  switch (message.type) {
    case "latestData":
      handleLatestData(message.payload);
      break;
    case "chartData":
      handleChartData(message.payload);
      break;
  }
};

const state = {
  charts: {
    past: null as Chart | null,
    humidity: null as Chart | null,
    pressure: null as Chart | null,
    solarPath: null as Chart | null,
  },
  configs: {
    last24h: null as ChartConfiguration | null,
    lastHour: null as ChartConfiguration | null,
  },
  ui: {
    activePastChart: "last24hChart" as "last24hChart" | "lastHourChart",
  },
};

function updateText(id: string, value: string) {
  const el = document.getElementById(id);
  if (el) {
    if (value != null) el.innerHTML = value;
    else el.innerHTML = "No Data";
  }
}

function updateTrend(
  value: number,
  valueEl: string,
  iconEl: string,
  upIcon: string,
  downIcon: string,
  unit: string,
  titleUp: string,
  titleDown: string,
) {
  updateText(valueEl, `${value}${unit}`);

  const icon = document.getElementById(iconEl) as HTMLImageElement;
  if (!icon) return;

  const rising = value > 0;
  icon.src = rising ? upIcon : downIcon;
  icon.title = rising ? titleUp : titleDown;
}

function replaceChart(
  current: Chart | null,
  ctx: CanvasRenderingContext2D,
  config: ChartConfiguration,
): Chart {
  if (current) current.destroy();
  return new Chart(ctx, config);
}

function handleLatestData(payload: any) {
  const { latestData, trends, dewPoint } = payload;

  updateText("currentTemp", `${latestData.temp.toFixed(1)}°C`);
  updateText("feelsLikeTemp", `${latestData.perceived_temp.toFixed(1)}°C`);
  updateText("currentAirpressure", `${latestData.pressure.toFixed(2)} hPa`);
  updateText("dewPoint", `${dewPoint.toFixed(2)}°C`);

  updateTrend(
    trends.temp_trend,
    "tempTrend",
    "tempTrendIcon",
    "/img/temp_arrow_up.svg",
    "/img/temp_arrow_down.svg",
    "°C/h",
    "Temperature is rising.",
    "Temperature is falling.",
  );

  updateTrend(
    trends.hum_trend,
    "humTrend",
    "humTrendIcon",
    "/img/increasing_hum.svg",
    "/img/decreasing_hum.svg",
    "%/h",
    "Humidity is rising.",
    "Humidity is falling.",
  );

  // Humidity chart
  const humConfig = payload.currentHumConfig;
  humConfig.options.plugins.annotation.annotations.humLabel.content = ({
    chart,
  }) => [chart.data.datasets[0].data[0].toFixed(1) + " %", "Humidity"];

  humConfig.options.plugins.annotation.annotations.humLabel.font = [
    {size: 100, family: "BitcountPropSingle" },
  ];

  state.charts.humidity = replaceChart(
    state.charts.humidity,
    currentHumCtx!,
    humConfig,
  );

  // Cache configs
  state.configs.lastHour = payload.lastHourConfig;

  if (state.ui.activePastChart === "lastHourChart") {
    state.charts.past = replaceChart(
      state.charts.past,
      pastDataCtx!,
      payload.lastHourConfig,
    );
  }
}

function handleChartData(payload: any) {
  state.configs.last24h = payload.last24hConfig;

  // Sun path chart
  const horizonAnnotation = {
    type: "line",
    yMin: 0,
    yMax: 0,
    borderColor: "grey",
    borderWidth: 2,
  };

  const currentHour = payload.solarPathData.currentSolarAngle.hour;
  const currentSolarAngle = payload.solarPathData.currentSolarAngle.angle;
  const hourAnnotation = {
    type: "point",
    xValue: new Date(currentHour),
    yValue: currentSolarAngle,
    backgroundColor: "rgba(224, 186, 21, 0.46)",
  };

  const solarPathConfig = payload.solarPathData.config;
  solarPathConfig.options.plugins.annotation.annotations.horizon =
    horizonAnnotation;
  solarPathConfig.options.plugins.annotation.annotations.currentSolarAngle =
    hourAnnotation;

  state.charts.solarPath = replaceChart(
    state.charts.solarPath,
    solarPathCtx!,
    solarPathConfig,
  );

  // Pressure chart
  state.charts.pressure = replaceChart(
    state.charts.pressure,
    airPressureDiffCtx!,
    payload.airPressureConfig,
  );

  // main chart
  if (state.ui.activePastChart === "last24hChart") {
    state.charts.past = replaceChart(
      state.charts.past,
      pastDataCtx!,
      payload.last24hConfig,
    );
  }
}

const dropDown = document.getElementById(
  "pastDataDropdownMenu",
) as HTMLSelectElement;
dropDown?.addEventListener("change", (e) => {
  const value = (e.target as HTMLSelectElement).value as
    | "lastHourChart"
    | "last24hChart";

  state.ui.activePastChart = value;

  const config =
    value === "lastHourChart" ? state.configs.lastHour : state.configs.last24h;

  if (!config) return;

  state.charts.past = replaceChart(state.charts.past, pastDataCtx!, config);
});

const recapSelection = document.getElementById("wrappedOptions") as HTMLSelectElement;
recapSelection.onchange = (e) => {
  const selection = (e.target as HTMLSelectElement).value;
  socket.send(JSON.stringify({type: "recapSelection", "selection": selection}));
};

window.addEventListener("resize", () => {
  Object.values(state.charts).forEach((chart) => chart?.resize());
});