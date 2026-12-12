// Task Scheduler sets the working directory to the configured Echo home.
// Set these only for this process, before the server reads its configuration.
process.env.ECHO_HOME = process.cwd();
process.env.NODE_ENV = "production";
process.env.ECHO_SERVICE = "1";
