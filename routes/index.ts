import express from "express";
import { InfluxDB, QueryApi } from "@influxdata/influxdb-client";
import { config } from "dotenv";
import { LinearRegression } from "../LinearRegression";
import { WebSocketServer } from "ws";
import { REFRESH, setRefreshState } from "./refreshData";
import { filter } from "mathjs";


config();

const router = express.Router();

const INFLUXDB_URL = process.env.INFLUXDB_URL;
const INFLUXDB_TOKEN = process.env.INFLUXDB_TOKEN;
const INFLUXDB_ORG = process.env.INFLUXDB_ORG;

// Chart colors
const GRID_COLOR = "rgba(117, 103, 103, 0.1)";
const HUMIDITY_COLOR = "#26c6da";
const TEMPERATURE_COLOR = "#f57f17";
const AIR_PRESSURE_COLOR = "rgba(122,122,122,0.25)";

const wss = new WebSocketServer({ port: 3001, host: "0.0.0.0" });

interface InfluxRow {
  _time: string;
  _value: number;
  _field?: string;
  _measurement?: string;
}

interface Entry {
  time: string;
  [field: string]: number | string;
}

/**
 * InfluxQuery class for querying time-series data from InfluxDB.
 * Provides a fluent interface for building and executing Flux queries.
 */
class InfluxQuery {
  queryApi: QueryApi;

  /**
   * Creates an InfluxQuery instance.
   * @param queryApi - The InfluxDB QueryApi instance to use for queries.
   */
  constructor(queryApi: QueryApi) {
    this.queryApi = queryApi;
  }

  /**
   * Executes a Flux query against InfluxDB based on provided parameters.
   * @param params - Query configuration object.
   * @param params.measurement - The measurement name to query from.
   * @param params.fields - Optional field names to filter by.
   * @param params.range - The time range (e.g., "-1h", "-24h").
   * @param params.aggregateWindow - Optional aggregation window configuration.
   * @param params.libImport - Optional Flux library imports.
   * @param params.variables - Optional query variables.
   * @param params.filters - Optional custom filter expressions.
   * @param params.includeDays - Optional flag to include day-of-week calculation.
   * @returns Promise<Entry[]> - Array of data entries with timestamps and fields.
   */
  async getData(params: {
    measurement: string;
    fields?: string[];
    range: string;
    aggregateWindow?: { time: string; offset: string; fun: string };
    libImport?: string[];
    variables?: { identifier: string; value: string }[];
    filters?: string[];
    includeDays?: boolean;
  }): Promise<Entry[]> {
    const {
      measurement,
      fields,
      range,
      aggregateWindow,
      libImport,
      variables,
      filters,
      includeDays,
    } = params;

    let query = ``;

    if (libImport) {
      libImport.forEach((lib) => (query += `import "${lib}"\n`));
    }

    if (variables && variables.length > 0) {
      variables.forEach(
        ({ identifier, value }) => (query += `${identifier} = ${value}\n`),
      );
    }

    query += `from(bucket:"wetterdaten")
    |> range(start: ${range})
    |> filter(fn: (r) => r._measurement == "${measurement}")`;

    if (fields && fields.length > 0) {
      query += ` |> filter(fn: (r) => ${fields
        .map((f) => `r._field == "${f}"`)
        .join(" or ")})`;
    }

    if (filters && filter.length > 0) {
      filters.forEach(
        (filter) => (query += ` |>filter(fn: (r) => ${filter})\n`),
      );
    }

    if (includeDays) {
      query += `|> map(fn: (r) => ({
        r with
        weekday: string(v: date.weekDay(t: r._time))
    }))`;
    }

    if (aggregateWindow) {
      query += ` |> aggregateWindow(every: ${aggregateWindow.time}, fn: ${aggregateWindow.fun}, createEmpty: false, offset: ${aggregateWindow.offset})`;
    }

    const dataMap = new Map<string, Record<string, number>>();

    for await (const { values, tableMeta } of this.queryApi.iterateRows(
      query,
    )) {
      const o = tableMeta.toObject(values) as InfluxRow;

      if (!dataMap.has(o._time)) {
        dataMap.set(o._time, {});
      }

      dataMap.get(o._time)![o._field!] = o._value;
    }

    return Array.from(dataMap.entries()).map(([time, fields]) => ({
      time: time,
      ...fields,
    }));
  }
}

/**
 * Calculates the day of the year (1-366) for the current date.
 * @returns The day number in the current year.
 */
function dayOfTheYear(): number {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 0, 0, 0, 0, 0);
  var diff = now.getTime() - start.getTime();
  var oneDay = 24 * 60 * 60 * 1000;
  var daysGone = Math.floor(diff / oneDay);
  return daysGone;
}

/**
 * Estimates the solar declination angle (in radians) using Spencer's formula.
 * Values vary between -23.45° (winter solstice) and +23.45° (summer solstice).
 * @param y - Fractional year in radians.
 * @returns Solar declination in radians.
 */
function estimateSunDeclination(y: number): number {
  return (
    0.006918 -
    0.399912 * Math.cos(y) +
    0.070257 * Math.sin(y) -
    0.006758 * Math.cos(2 * y) +
    0.000907 * Math.sin(2 * y) -
    0.002697 * Math.cos(3 * y) +
    0.00148 * Math.sin(3 * y)
  );
}

/**
 * Calculates the equation of time correction (in minutes).
 * Accounts for the difference between apparent solar time and mean solar time.
 * @param y - Fractional year in radians.
 * @returns Equation of time in minutes.
 */
function equationOfTime(y: number): number {
  return (
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(y) -
      0.032077 * Math.sin(y) -
      0.014615 * Math.cos(2 * y) -
      0.040849 * Math.sin(2 * y))
  );
}

/**
 * Converts degrees to radians.
 * @param deg - Angle in degrees.
 * @returns Angle in radians.
 */
function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Converts radians to degrees.
 * @param rad - Angle in radians.
 * @returns Angle in degrees.
 */
function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Extracts the minutes portion from a decimal hours value.
 * @param hours - Time value in decimal hours.
 * @returns Minutes component (0-59).
 */
function getMinutes(hours: number): number {
  const roundedHours = Math.round(hours * 100) / 100;
  const minutesPercent = Math.round((roundedHours % 1) * 100) / 100;
  const minutes = Math.round(minutesPercent * 60);
  return minutes;
}

/**
 * Calculates sunrise and sunset times for the current day at the Düren location.
 * Uses astronomical formulas with hardcoded latitude/longitude for Düren, Germany.
 * @returns Object with sunrise and sunset Date objects (UTC).
 */
function getSunriseAndSunset() {
  var now = new Date();
  var days = now.getFullYear() % 4 == 0 ? 366 : 365;
  var hour = now.getHours();

  const day = dayOfTheYear();

  const fractionalYear = ((2 * Math.PI) / days) * (day - 1 + (hour - 12) / 24);
  const sunDeclination = estimateSunDeclination(fractionalYear);
  const eqtime = equationOfTime(fractionalYear);

  const zenithInRad = toRadians(90.833);
  const latInRad = toRadians(50.83864251054131);
  const long = 6.48893228274021;

  const sunriseHourAngle = Math.acos(
    Math.cos(zenithInRad) / (Math.cos(latInRad) * Math.cos(sunDeclination)) -
      Math.tan(latInRad) * Math.tan(sunDeclination),
  );

  const sunsetHourAngle = -sunriseHourAngle;

  const rawSunriseInUTCMinutes =
    720 - 4 * (long + toDeg(sunriseHourAngle)) - eqtime;
  const rawSunsetInUTCMinutes =
    720 - 4 * (long + toDeg(sunsetHourAngle)) - eqtime;

  const sunriseInUTCHours = rawSunriseInUTCMinutes / 60;
  const sunsetInUTCHours = rawSunsetInUTCMinutes / 60;

  const sunriseUTCMinutes = getMinutes(sunriseInUTCHours);
  const sunsetUTCMinutes = getMinutes(sunsetInUTCHours);

  // Final date objects for sunrise and sunset in UTC
  const sunriseDate = new Date();
  sunriseDate.setUTCHours(Math.trunc(sunriseInUTCHours));
  sunriseDate.setUTCMinutes(sunriseUTCMinutes);

  const sunsetDate = new Date();
  sunsetDate.setUTCHours(Math.trunc(sunsetInUTCHours));
  sunsetDate.setUTCMinutes(sunsetUTCMinutes);

  return { sunrise: sunriseDate, sunset: sunsetDate };
}

/**
 * Calculates the solar declination angle (in degrees) for a given time.
 * Values range from -23.45° (winter solstice) to +23.45° (summer solstice).
 * Uses the spring equinox (March 20) as a reference point.
 * @param unixTime - Unix timestamp (milliseconds).
 * @returns Solar declination in degrees.
 */
function getSolarDeclination(unixTime: number) {
  const springEquinoxDate = new Date(
    Date.UTC(new Date().getUTCFullYear(), 2, 20, 0, 0, 0, 0),
  );

  var diff = unixTime - springEquinoxDate.getTime();

  // This year's Spring Equinox wasn't yet -> take last year's instead as reference
  if (diff < 0) {
    springEquinoxDate.setUTCFullYear(springEquinoxDate.getUTCFullYear() - 1);
    diff = unixTime - springEquinoxDate.getTime();
  }

  // Convert ms since last Spring Equinox into days
  const daysSinceSpringEquinox = diff / (1000 * 60 * 60 * 24);

  return (
    (23 + 27 / 60) *
    Math.sin(toRadians((360 * daysSinceSpringEquinox) / 365.25))
  );
}

/**
 * Calculates the Greenwich Sidereal Time (GST) in hours for a given Unix timestamp.
 * GST is used in celestial coordinate calculations.
 * @param unixTime - Unix timestamp (milliseconds).
 * @returns Greenwich Sidereal Time in hours (0-24).
 */
function getGSTInHours(unixTime: number) {
  const j2000 = Date.UTC(2000, 0, 1, 11, 58, 55, 816);

  const daysSinceJ2000 = (unixTime - j2000) / (1000 * 60 * 60 * 24);
  const t = daysSinceJ2000 / 36525.0;

  const gstInDegree =
    280.46061837 +
    360.98564736629 * daysSinceJ2000 +
    0.000387933 * Math.pow(t, 2) -
    Math.pow(t, 3) / 38710000.0;

  return (gstInDegree % 360) / 15;
}

/**
 * Calculates the solar hour angle in hours for a given Unix timestamp.
 * The hour angle is the angular distance of the sun from the observer's meridian.
 * Uses hardcoded longitude for Düren, Germany (~6.48°E).
 * @param unixTime - Unix timestamp (milliseconds).
 * @returns Solar hour angle in hours.
 */
function getSolarHourAngle(unixTime: number) {
  const gst = getGSTInHours(unixTime);
  const long = 6.483 / 15; // ~longitude of Düren in hours
  const sunRA = 0.483; /** TO-DO */

  const lst = (gst + long + 24) % 24;
  const sunHA = (lst - sunRA + 24) % 24;

  return sunHA;
}

/**
 * Calculates the solar altitude angle (elevation) in radians for a given Unix timestamp.
 * The altitude is the angle of the sun above the horizon at the Düren location.
 * Uses hardcoded latitude for Düren, Germany (~50.08°N).
 * @param unixTime - Unix timestamp (milliseconds).
 * @returns Solar altitude angle in radians.
 */
function getSolarAltitudeAngle(unixTime: number) {
  const sunHA = toRadians(getSolarHourAngle(unixTime) * 15);
  const sunDEC = toRadians(getSolarDeclination(unixTime));
  const lat = toRadians(50.08); // ~latitude of Düren in radians

  const altAngle = Math.asin(
    Math.cos(lat) * Math.cos(sunDEC) * Math.cos(sunHA) +
      Math.sin(lat) * Math.sin(sunDEC),
  );

  return altAngle;
}

/**
 * Returns the solar altitude (in degrees) for each hour (UTC) of the given date.
 * If no date is provided, today's date (UTC) is used.
 * The returned Map keys are Date objects (UTC hours) and values are degrees.
 */
function getTodaysSolarPath(
  referenceDate: Date = new Date(),
): Map<Date, number> {
  const sunAltitudes = new Map<Date, number>();

  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();
  const day = referenceDate.getUTCDate();

  for (let hour = 0; hour < 24; hour++) {
    const unixTime = Date.UTC(year, month, day, hour, 0, 0, 0);
    const solarAngleRad = getSolarAltitudeAngle(unixTime);
    const solarAngleDeg = toDeg(solarAngleRad);

    // Round to 2 decimals for a cleaner chart display
    sunAltitudes.set(new Date(unixTime), solarAngleDeg);
  }

  return sunAltitudes;
}

/**
 * Calculates dew point temperature from relative humidity and air temperature.
 * Uses the Magnus formula approximation.
 * @param relHum - Relative humidity as a percentage (0-100).
 * @param temp - Air temperature in degrees Celsius.
 * @returns Dew point temperature in degrees Celsius.
 */
function calculateDewPoint(relHum: number, temp: number) {
  const b = 17.625;
  const c = 243.04;
  const gamma = Math.log(relHum / 100) + (b * temp) / (c + temp);
  const dewPoint = (c * gamma) / (b - gamma);
  return dewPoint;
}

/**
 * Broadcasts a JSON message to all connected WebSocket clients.
 * Only sends to clients in the OPEN state.
 * @param data - Data object to serialize and broadcast.
 */
function broadcast(data: any) {
  const json = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState == client.OPEN) {
      client.send(json);
    }
  });
}

const queryApi = new InfluxDB({
  url: INFLUXDB_URL!,
  token: INFLUXDB_TOKEN!,
}).getQueryApi({ org: INFLUXDB_ORG! });

/**
 * Prepares the latest weather data with trends and chart configurations.
 * Queries the last hour of data from InfluxDB and calculates current conditions,
 * humidity doughnut chart, and 2-hour trend data.
 * @returns Object containing latest data, trends, current humidity config, last hour chart config, and dew point.
 */
async function prepareLatestData() {
  const influxData = new InfluxQuery(queryApi);

  const latestData = await influxData.getData({
    measurement: "periodic_data",
    fields: ["temp", "hum", "pressure", "perceived_temp"],
    range: "-1h",
  });

  latestData.reverse();

  const temp = Number(latestData[0]?.temp) || null;
  const relHum = Number(latestData[0]?.hum) || null;

  var dewPoint = null;

  if (temp != null || relHum != null) {
    dewPoint = calculateDewPoint(relHum, temp);
  }

  const currentHumidityData = [relHum, 100 - relHum];

  const currentHumConfig = {
    type: "doughnut",
    data: {
      datasets: [
        {
          label: "Humidity (%)",
          data: currentHumidityData,
          backgroundColor: [HUMIDITY_COLOR, "#a3a3a372"],
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      aspectRatio: 2,
      circumference: 180,
      rotation: -90,
      plugins: {
        annotation: {
          annotations: {
            humLabel: {
              type: "doughnutLabel",
              content: null,
              drawTime: "beforeDraw",
              position: {
                y: "-50%",
              },
              font: [{ size: 50, weight: "bold" }, { size: 20 }],
              color: HUMIDITY_COLOR,
            },
          },
        },
        legend: {
          display: false,
        },
        tooltip: {
          enabled: false,
        },
      },
    },
  };

  const lastHourData: Entry[] = await influxData.getData({
    measurement: "periodic_data",
    range: "-1h",
  });

  /** last hour graph */
  const lastHourLabels = lastHourData.map((entry) =>
    new Date(entry.time).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
  );

  const lastHourTemperatureData = lastHourData.map((entry) => entry.temp);
  const lastHourHumidityData = lastHourData.map((entry) => entry.hum);

  const lastHourConfig = {
    data: {
      datasets: [
        {
          type: "line",
          label: "Temperature (°C)",
          data: lastHourTemperatureData,
          backgroundColor: TEMPERATURE_COLOR,
          borderColor: TEMPERATURE_COLOR,
          pointRadius: 0,
          hoverRadius: 4,
          order: 1,
          yAxisID: "A",
        },
        {
          type: "line",
          label: "Humidity (%)",
          data: lastHourHumidityData,
          backgroundColor: HUMIDITY_COLOR,
          borderColor: HUMIDITY_COLOR,
          pointRadius: 0,
          hoverRadius: 4,
          yAxisID: "B",
        },
      ],
      labels: lastHourLabels,
    },
    options: {
      maintainAspectRatio: true,
      scales: {
        x: {
          grid: {
            color: "rgba(0,0,0,0.1)",
            maxTicksLimit: 8,
          },
        },
        A: {
          type: "linear",
          stacked: false,
          title: {
            display: true,
            text: "Temperature (°C) / Humidity (%)",
          },
          grid: {
            color: GRID_COLOR,
          },
          position: "left",
        },
        B: {
          type: "linear",
          title: {
            display: true,
            text: "Humidity (in %)",
          },
          position: "right",
          grid: {
            drawOnChartArea: false,
          },
        },
      },
      responsive: true,
      interaction: { mode: "index", intersect: false },
      stacked: false,
    },
  };

  const trendData = await influxData.getData({
    measurement: "periodic_data",
    range: "-2h",
    fields: ["temp", "hum"],
    aggregateWindow: { time: "10m", offset: "0h", fun: "mean" },
  });

  const tempModel2h = new LinearRegression({
    x: trendData.map((e) => e.time),
    y: trendData.map((e) => Number(e.temp)),
  });

  const humModel2h = new LinearRegression({
    x: trendData.map((e) => e.time),
    y: trendData.map((e) => Number(e.hum)),
  });

  const trends = {
    temp_trend: tempModel2h.m.toFixed(1),
    hum_trend: humModel2h.m.toFixed(1),
  };

  return {
    latestData: latestData[0],
    trends: trends,
    currentHumConfig: currentHumConfig,
    lastHourConfig: lastHourConfig,
    dewPoint: dewPoint,
  };
}

/**
 * Prepares chart data for the dashboard including 24-hour trends, 14-day air pressure,
 * and today's solar path for visualization.
 * @returns Object containing last 24h chart config, air pressure config, and solar path data with current angle.
 */
async function prepareChartData() {
  const influxData = new InfluxQuery(queryApi);

  const last24hData = await influxData.getData({
    measurement: "periodic_data",
    range: "-24h",
    aggregateWindow: { time: "30m", offset: "0h", fun: "mean" },
  });

  last24hData.pop();

  const labels = last24hData.map((entry) =>
    new Date(entry.time).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
  );
  const temperatureData = last24hData.map((entry) => entry.temp);
  const humidityData = last24hData.map((entry) => entry.hum);

  const last24hConfig = {
    data: {
      datasets: [
        {
          type: "line",
          label: "Temperature (°C)",
          data: temperatureData,
          backgroundColor: TEMPERATURE_COLOR,
          borderColor: TEMPERATURE_COLOR,
          pointRadius: 0,
          hoverRadius: 4,
          order: 1,
          yAxisID: "A",
        },
        {
          type: "line",
          label: "Humidity (%)",
          data: humidityData,
          backgroundColor: HUMIDITY_COLOR,
          borderColor: HUMIDITY_COLOR,
          pointRadius: 0,
          hoverRadius: 4,
          order: 1,
          yAxisID: "B",
        },
      ],
      labels: labels,
    },
    options: {
      maintainAspectRatio: true,
      scales: {
        x: {
          ticks: {
            autoSkip: true,
            maxTicksLimit: 8,
          },
          grid: {
            color: GRID_COLOR,
          },
        },
        A: {
          type: "linear",
          title: {
            display: true,
            color: "#ffffff",
            font: {
              weight: "bold",
            },
            text: "Temperature (in °C)",
          },
          position: "left",
          grid: {
            color: GRID_COLOR,
          },
        },
        B: {
          type: "linear",
          title: {
            display: true,
            color: "#ffffff",
            font: {
              weight: "bold",
            },
            text: "Humidity (in %)",
          },
          position: "right",
          grid: {
            drawOnChartArea: false,
          },
        },
      },
      responsive: true,
      interaction: { mode: "index", intersect: false },
      stacked: false,
    },
  };

  /** Storm forecasting */
  const airPressureLongTerm = await influxData.getData({
    measurement: "periodic_data",
    range: "-14d",
    fields: ["pressure"],
    aggregateWindow: { time: "1d", offset: "0h", fun: "mean" },
  });

  airPressureLongTerm.pop();

  const airPressureDiffConfig = {
    data: {
      datasets: [
        {
          type: "line",
          borderColor: "#7a7a7aff",
          pointRadius: 0,
          hoverRadius: 4,
          label: "Air Pressure (in hPa)",
          data: airPressureLongTerm.map((entry) => entry.pressure),
        },
      ],
      labels: airPressureLongTerm.map((entry) =>
        new Date(entry.time).toLocaleDateString([], {
          day: "2-digit",
          month: "short",
        }),
      ),
    },
    options: {
      scales: {
        y: {
          type: "linear",
          title: {
            display: true,
            text: "Air pressure (hPa)",
            color: "#ffffff",
            font: {
              weight: "bold",
            },
          },
          grid: {
            drawnOnChartArea: true,
            color: GRID_COLOR,
          },
        },
        x: {
          title: {
            display: true,
          },
          ticks: {
            autoSkip: true,
            maxTicksLimit: 6,
          },
          grid: {
            drawnOnChartArea: true,
            color: GRID_COLOR,
          },
        },
      },
      plugins: {
        legend: {
          display: false,
        },
        tooltip: {
          enabled: true,
        },
      },
    },
    maintainAspectRatio: true,
    responsive: true,
    interaction: { mode: "index", intersect: false },
    stacked: false,
  };

  const solarPathData = getTodaysSolarPath();
  const altitudes = [];
  const hours = [];
  var currentSolarAngle = null;
  var currentHour = new Date().getUTCHours();

  solarPathData.forEach((val: number, key: Date) => {
    if (key.getUTCHours() == new Date().getUTCHours()) {
      currentSolarAngle = val;
    }
    altitudes.push(val);
    hours.push(key);
  });

  const solarPathConfig = {
    data: {
      datasets: [
        {
          type: "line",
          borderColor: "#cbb641ff",
          data: altitudes,
          pointRadius: 0,
          hoverRadius: 0,
        },
      ],
      labels: hours.map((hour: Date) =>
        hour.toLocaleTimeString([], { hour: "2-digit" }),
      ),
    },
    options: {
      scales: {
        x: {
          display: false,
        },
        y: {
          display: false,
        },
      },
      plugins: {
        annotation: {
          annotations: {
            horizon: null,
            currentSolarAngle: null,
          },
        },
        legend: {
          display: false,
        },
        tooltip: {
          enabled: false,
        },
      },
      maintainAspectRatio: true,
      responsive: true,
      interaction: { mode: "index", intersect: false },
    },
  };

  return {
    last24hConfig: last24hConfig,
    airPressureConfig: airPressureDiffConfig,
    solarPathData: {
      config: solarPathConfig,
      currentSolarAngle: {
        hour: currentHour,
        angle: currentSolarAngle,
      },
    },
  };
}

/** Send data initialy over websockets */
wss.on("connection", async (client) => {
  const latestData = await prepareLatestData();
  const chartData = await prepareChartData();

  if (client.readyState == client.OPEN) {
    client.send(
      JSON.stringify({
        type: "latestData",
        payload: latestData,
      }),
    );
    client.send(JSON.stringify({ type: "chartData", payload: chartData }));
  }

  client.on("message", (msg) => {
    try {
      const data = JSON.parse(msg.toString());
      if (data.type === "recapSelection") {
        handleRecapSelection(data);
      }
    } catch (err) {
      console.error("Invalid JSON:", err);
    }
  });
});

/** Send data when new data is saved in db */
setInterval(async () => {
  if (REFRESH) {
    broadcast({
      type: "latestData",
      payload: await prepareLatestData(),
    });
    setRefreshState(false);
    broadcast({
      type: "chartData",
      payload: await prepareChartData(),
    });
  }
}, 1000);

/**
 * Queries weather data for the current week from InfluxDB.
 * Calculates daily mean, min, and max values and adds weekday labels.
 * @returns Array of daily weather records with aggregated values and weekday names.
 */
async function getWeatherRecapData(startDate: number, endDate: number) {
  var influxQuery = new InfluxQuery(queryApi);

  const startTimestamp = new Date(startDate);
  const endTimestamp = new Date(endDate);

  const lastWeekMean = await influxQuery.getData({
    libImport: ["experimental/date/boundaries"],
    measurement: "periodic_data",
    range: `${startTimestamp.toISOString()}, stop: ${endTimestamp.toISOString()}`,
    aggregateWindow: { time: "1d", offset: "-2h", fun: "mean" },
  });

  const dailyMin = await influxQuery.getData({
    libImport: ["experimental/date/boundaries"],
    measurement: "periodic_data",
    range: `${startTimestamp.toISOString()}, stop: ${endTimestamp.toISOString()}`,
    aggregateWindow: { time: "1d", offset: "-2h", fun: "min" },
  });

  const dailyMax = await influxQuery.getData({
    libImport: ["experimental/date/boundaries"],
    measurement: "periodic_data",
    range: `${startTimestamp.toISOString()}, stop: ${endTimestamp.toISOString()}`,
    aggregateWindow: { time: "1d", offset: "-2h", fun: "max" },
  });

  // remove current day
  lastWeekMean.pop();
  dailyMin.pop();
  dailyMax.pop();

  // Add week days
  const weekDays = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  lastWeekMean.forEach((day) => {
    const dayIndex = new Date(day.time).getUTCDay() - 1;
    day["temp"] = Number(day["temp"]).toFixed(2);
    day["weekday"] = weekDays[dayIndex < 0 ? 6 : dayIndex];
    day["maxTemp"] = Number(dailyMax[lastWeekMean.indexOf(day)].temp).toFixed(
      2,
    );
    day["minTemp"] = Number(dailyMin[lastWeekMean.indexOf(day)].temp).toFixed(
      2,
    );
  });

  return lastWeekMean;
}

function daysInMonth(i: number) {
  switch (i) {
    case 0:
    case 2:
    case 4:
    case 6:
    case 7:
    case 9:
    case 11:
      return 31;
    case 3:
    case 5:
    case 8:
    case 10:
      return 30;
    case 1:
      if (new Date().getUTCFullYear() % 4 == 0) return 29;
      else return 28;
  }
}

async function handleRecapSelection(selection: JSON) {
  const selectedOption = selection["selection"];
  var data = null;
  var startDate = null;

  const dayInMs = 86_400_000;
  const today = new Date();
  const endDate = today.getTime();

  switch (selectedOption) {
    case "weekly":
      startDate = endDate - 7 * dayInMs;
      data = await getWeatherRecapData(startDate, endDate);
      return getWeeklyStats(data);
    case "monthly":
      startDate = endDate - daysInMonth(today.getMonth() - 1) * dayInMs;
      data = await getWeatherRecapData(startDate, endDate);
      return getMonthlyStats(data);
    case "yearly":
      const daysInYear = today.getFullYear() % 4 == 0 ? 366 : 365;
      startDate = endDate - daysInYear * dayInMs;
      return getYearlyStats(data);
  }
}

const warmDayStreak = (data: Entry[]) => {
  let tempMean = 0;
  data.forEach((entry) => (tempMean += Number(entry["temp"])));
  tempMean /= data.length;
  let longestStreak = 0;
  let streak = 0;
  
  for (let i = 0; i < data.length; i++) {
    const temp = Number(data[i]["temp"]);
    if (temp >= tempMean) {
      streak += 1;
      console.log(data[i]);
    } else {
      longestStreak = Math.max(longestStreak, streak);
      streak = 0;
    }
  }

  longestStreak = Math.max(longestStreak, streak);

  return longestStreak;
};

function getWeeklyStats(weatherData: Entry[]) {
  const highestTemperature = weatherData.reduce((a, b) =>
    a["maxTemp"] > b["maxTemp"] ? a : b,
  );
  const lowestTemperature = weatherData.reduce((a, b) =>
    a["minTemp"] > b["minTemp"] ? a : b,
  );
  const wettestDay = weatherData.reduce((a, b) =>
    a["hum"] > b["hum"] ? a : b,
  );

  const avgWarmestDay = weatherData.reduce((a, b) =>
    a["temp"] > b["temp"] ? a : b,
  );
  const avgColdestDay = weatherData.reduce((a, b) =>
    a["temp"] < b["temp"] ? a : b,
  );

  console.log(warmDayStreak(weatherData));

  return {
    highestTemp: highestTemperature,
    lowestTemp: lowestTemperature,
    wettestDay: wettestDay,
    avgWarmestDay: avgWarmestDay,
    avgColdestDay: avgColdestDay,
  };
}

function getMonthlyStats(data: Entry[]) {
  const highestTemperature = data.reduce((a, b) =>
    a["maxTemp"] > b["maxTemp"] ? a : b,
  );
  const lowestTemperature = data.reduce((a, b) =>
    a["minTemp"] > b["minTemp"] ? a : b,
  );

  console.log(warmDayStreak(data));
}

function getYearlyStats(data: Entry[]) {
  throw new Error("Function not implemented.");
}

const today = new Date();
const endTimestamp = today.getTime();
const startDate = endTimestamp - 7 * 24 * 60 * 60 * 1000;

router.get("/", async (_req, res) => {
  res.render("../views/index", {
    sunData: getSunriseAndSunset(),
    weeklyStats: getWeeklyStats(
      await getWeatherRecapData(startDate, endTimestamp),
    ),
  });
});

export const indexRoute = router;
