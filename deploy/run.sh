#!/bin/sh
# Entry point for AWS Lambda (used with the Lambda Web Adapter layer).
# Lambda starts this in /var/task, where the app was copied.
exec node bin/www
