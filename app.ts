import express from "express";
import routes from "./routes.js";

const app = express();
const PORT = 8000;

app.set("view engine", "ejs");
app.use(express.static("public"));

routes(app);

app.listen(PORT, (error) => {
  if (!error)
    console.log(
      "Server is successfully running: " + `http://localhost:${PORT}`
    );
  else console.log("Error occurred, server can't start", error);
});

app.locals.formatTime = (date: Date) => {
  if (!date || !(date instanceof Date)) return "";
  return date.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
  });
};

app.locals.formatDate = (date: Date) => {
  if (!date || !(date instanceof Date)) return "";
  return date.toLocaleDateString("en-UK", {
    dateStyle: "full"
  });
};
