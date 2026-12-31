'use strict';

console.log ("Running in NODE_ENV=" + process.env.NODE_ENV);

const express = require('express');
var cookieSession = require('cookie-session');
var cookieParser = require('cookie-parser');
var compression = require('compression');
var Grant = require('grant').express()
const Flickr = require('flickr-sdk')
const { createContextCache } = require('./contexts')

// Pool lookups: cached for 5 minutes, at most 5 Flickr calls at once per instance.
const contexts = createContextCache({ ttlMs: 5 * 60 * 1000, max: 5000, concurrency: 5 })


// NOTE: Groopy needs two .env files to run.  .env.local and .env.prod

const envFile = ".env." + process.env.NODE_ENV
var habitat = require("habitat");
habitat.load(envFile);   // optional: on Lambda the settings are real environment variables
var env = new habitat(),
    flickrOptions = env.get("FLICKR");

// (Deliberately not logging the options: they contain the Flickr secret and
// the session secret, and logs are kept in CloudWatch.)


// Constants
const PORT = 8080;


// Load the Grant and Purest libraries used for auth and comms.
var grant = new Grant (
  {
    "defaults": {
      "origin": flickrOptions.origin,
      "transport": "querystring"
    },
    "flickr": {
      "key": flickrOptions.api_key,
      "secret": flickrOptions.api_secret,
      "callback": flickrOptions.callback,
      "scope": [flickrOptions.permissions]
    }
  }
);

// App
const app = express();

// Behind CloudFront/Lambda the original request was HTTPS (see X-Forwarded-Proto)
app.set('trust proxy', true);

var path = require('path');
app.use(express.static(path.join(__dirname, 'public')));

app.use(cookieSession({
  name: 'groopy-session-default',
  keys: [flickrOptions.session_secret1, flickrOptions.session_secret1]
}))



app.use(grant);
app.use(cookieParser());

// Add in some basic security middleware
var helmet = require('helmet');
app.use(helmet());

// Add in compresison to speed up the app generally
app.use(compression());


//******************************************************************************
//
// Helper function to instantiate a new flickr connection object using the
// tokens and things from the request message.  Need to use the request tokens
// to support multiple users.
//
//******************************************************************************
function frickr(req) {
  return new Flickr(Flickr.OAuth.createPlugin(
    flickrOptions.api_key,
    flickrOptions.api_secret,
    req.cookies.groopy2.access_token,
    req.cookies.groopy2.access_secret
  ));
}


//******************************************************************************
//
// Sends a failed Flickr call back to the browser as {stat, code, message}.
// The raw error object must never be sent or logged: it contains the request
// that failed, including the user's OAuth token and signature.
//
//******************************************************************************
function fail(res, err, id) {
  err = err || {};
  // Flickr error 98 = invalid/expired auth token (e.g. the user revoked access).
  // The front end sends the user to sign in again on code 999 ("not logged on").
  if (String(err.code) === "98") {
    res.clearCookie('groopy2');
    res.end(JSON.stringify({"stat":"fail", "code":"999", "message":"Not logged on"}));
    return;
  }
  var body = {
    stat: "fail",
    code: err.code || err.status || 0,
    message: String(err.message || "Request failed").slice(0, 200)
  };
  if (id) {
    body.id = id;
  }
  console.log("[error] " + body.code + " " + body.message);
  res.end(JSON.stringify(body));
}


//******************************************************************************
//
// The authentication call back once the call to the server is complete.
// All it does is store the access toke and secret in the cookie.
//
//******************************************************************************
app.get('/authcallback', function (req, res) {
  // TODO this should be one cookie storing an object.
  console.log("Sign-in");
  var cookie_content = {};
  // No Flickr details (e.g. the sign-in was started on another host, or the user
  // said no): send them round again rather than crashing.
  if (!req.query.raw || !req.query.raw.user_nsid) {
    res.redirect('/connect/flickr');
    return;
  }
  cookie_content = req.query;
  cookie_content.user_id = req.query.raw.user_nsid ;

  res.clearCookie('groopy');   // drop any cookie left from the previous Flickr key
  var expire_time = 5 * 365 * 24 * 3600000;  // 5 years
  // httpOnly: the browser code never reads this cookie, so scripts can't either.
  // secure only when the request really was HTTPS (so local http still works).
  res.cookie('groopy2' , cookie_content, {maxAge : expire_time, httpOnly : true, secure : req.secure, sameSite : 'lax'});

  res.redirect(flickrOptions.post_auth_redirect);
});


//******************************************************************************
//
// Logs out the user by deleting the session cookie.
//
//******************************************************************************
app.get('/logout', function(req,res){
  // TODO this should be one cookie storing an object.
  res.clearCookie('groopy2');
  res.clearCookie('groopy');   // the old cookie (tokens from the previous Flickr key)
  res.send('Logged out');
});


//******************************************************************************
//
// This route only exists in order to quickly test the Flickr API is working
//
//******************************************************************************
app.get('/flickr_test', function (req, res) {
  frickr(req).test.login().then(function (resp) {
    res.end(JSON.stringify(resp.body));
  }).catch(function (err) {
    fail(res, err);
  });
});


//******************************************************************************
//
// Run a search against Flickr.
// Example:
// http://localhost:6002/photos?group_id=14813384@N00&page=2&per_page=10&sort=date-posted-asc&text=watch
//
// Valid query params:  group_id, page, per_page, sort, text
//
//******************************************************************************
app.get('/photos', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {

    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  var params = {
    api_key: flickrOptions.api_key,
    user_id: req.cookies.groopy2.user_id,
    privacy_filter: 1,
    extras: "views, url_q, count_faves"
  } ;

  if (req.query.group_id) {
    params.group_id = req.query.group_id;
  }

  if (req.query.page) {
    params.page = req.query.page ;
  }

  if (req.query.per_page) {
    params.per_page = req.query.per_page;
  } else {
    params.per_page = 25;
  }

  if (req.query.sort) {
    params.sort = req.query.sort;
  }

  if (req.query.text) {
    params.text = req.query.text;
  }

  var start = new Date().getTime();
  frickr(req).photos.search(params).then(function (resp) {
    resp.body.flickr_time_taken = new Date().getTime() - start;
    res.end(JSON.stringify(resp.body));
  }).catch(function (err) {
    fail(res, err);
  });
});

//******************************************************************************
//
// Returns the detail of the faves for a photo.
// Example:
// http://localhost:6002/faves/34865737241
//
//******************************************************************************
app.get('/faves/:photo_id', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {
    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  var params = {
    api_key: flickrOptions.api_key,
    user_id: req.cookies.groopy2.user_id,
    photo_id: req.params.photo_id
  } ;

  var start = new Date().getTime();
  frickr(req).photos.getFavorites(params).then(function (resp) {
    resp.body.flickr_time_taken = new Date().getTime() - start;
    res.end(JSON.stringify(resp.body));
  }).catch(function (err) {
    fail(res, err);
  });
});


//******************************************************************************
//
// Get the list of groups.
// Example:  http://localhost:6002/photo/22237689693
//
// Returns "stat":"ok" if it worked.
// Returned "stat":"fail" if something went wrong.
//
//******************************************************************************
app.get('/photo/:photo_id', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {
    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  var params = {
    api_key: flickrOptions.api_key,
    photo_id: req.params.photo_id
  } ;


  var start = new Date().getTime();
  // Served from the cache when possible; at most CONTEXT_CONCURRENCY Flickr calls at once.
  contexts.lookup(String(req.params.photo_id), function () {
    return frickr(req).photos.getAllContexts(params).then(function (resp) {
      return resp.body;
    });
  }).then(function (body) {
    body.id = req.params.photo_id;
    body.flickr_time_taken = new Date().getTime() - start;
    res.end(JSON.stringify(body));
  }).catch(function (err) {
    fail(res, err);
  });
});


//******************************************************************************
//
// Move the photo between groups
//
//******************************************************************************
app.get('/move/:photo_id/:from_pool/:to_pool', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {
    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  var result = {};
  result.id = req.params.photo_id;
  result.from_pool = req.params.from_pool;
  result.to_pool = req.params.to_pool;

  // The cached pool list for this photo is about to be wrong.
  contexts.invalidate(String(req.params.photo_id));

  var params = {
    api_key: flickrOptions.api_key,
    photo_id: req.params.photo_id,
    group_id: req.params.to_pool
  } ;

  // Remove the photo from the old group, then respond.  If the 'from pool' is
  // undefined then there is nothing to remove so just respond ok.
  function removeFromOldPool(addBody) {
    if (req.params.from_pool == "undefined") {
      addBody.id = req.params.photo_id;
      res.end(JSON.stringify(addBody));
      return;
    }

    var removeParams = {
      api_key: flickrOptions.api_key,
      photo_id: req.params.photo_id,
      group_id: req.params.from_pool
    } ;

    frickr(req).groups.pools.remove(removeParams).then(function (resp) {
      var body = resp.body;
      if (!body) {
        var resultbody = {};
        resultbody.id = req.params.photo_id;
        resultbody.stat = "ok";
        res.end(JSON.stringify(resultbody));
      } else {
        body.id = req.params.photo_id;
        res.end(JSON.stringify(body));
      }
    }).catch(function (err) {
      fail(res, err, req.params.photo_id);
    });
  }

  // Flickr error 3 ("already in pool") comes from the group's own pool list,
  // which can hold a stale record the photo's own list (getAllContexts) doesn't
  // show.  Only trust it, and go on to remove the photo from the old group, if
  // the photo itself lists the target group.  Otherwise leave the old group
  // alone so the photo is never left in no Views group.
  function handleAlreadyInPool() {
    frickr(req).photos.getAllContexts({
      api_key: flickrOptions.api_key,
      photo_id: req.params.photo_id
    }).then(function (resp) {
      var pools = (resp.body && resp.body.pool) || [];
      var inTarget = pools.some(function (p) { return p.id == req.params.to_pool; });
      if (inTarget) {
        removeFromOldPool({stat: "ok"});
      } else {
        res.end(JSON.stringify({
          stat: "fail",
          code: "stale-pool",
          id: req.params.photo_id,
          message: "Flickr says this photo is already in that group, but the photo itself doesn't list the group. " +
                   "It has not been removed from its current group. This looks like a stale record at Flickr: " +
                   "remove the photo from that group on Flickr, then try again."
        }));
      }
    }).catch(function (err) {
      fail(res, err, req.params.photo_id);
    });
  }

  // The Flickr client rejects the promise when Flickr returns stat "fail", so
  // add failures (eg the photo limit is reached) arrive in the catch below.
  frickr(req).groups.pools.add(params).then(function (resp) {
    removeFromOldPool(resp.body);
  }).catch(function (err) {
    if (err && String(err.code) === "3") {
      handleAlreadyInPool();
      return;
    }
    // Any other failure: return the error so the UI can show it.
    fail(res, err, req.params.photo_id);
  });
});

//******************************************************************************
//
// Join the logged on user to the specified group.
// e.g. http://localhost:6002/group/665334@N25
//
// Returns "stat":"ok" if it worked.
// Returned "stat":"fail" if something went wrong.
//
//******************************************************************************
app.get('/group/:group_id', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {
    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  var params = {
    api_key: flickrOptions.api_key,
    group_id: req.params.group_id
  } ;

  frickr(req).groups.join(params).then(function (resp) {
    resp.body.id = req.params.photo_id;
    resp.body.group_id = req.params.group_id;
    res.end(JSON.stringify(resp.body));
  }).catch(function (err) {
    fail(res, err);
  });
});

//******************************************************************************
//
// Returns the value of the message environment variable:  'GROOPY_MSG'
//
//******************************************************************************
app.get('/message', function(req,res){
  res.send(process.env.GROOPY_MSG);
});




//******************************************************************************
//
// This is a bit of an anomolous function.  It allows the user to
// provide a search string.  All it does is call index.html with a parameter
// which is then picked up.
// e.g. http://localhost:6002/car
// Will search for cars
//
// Returns "stat":"ok" if it worked.
// Returned "stat":"fail" if something went wrong.
//
//******************************************************************************
app.get('/:text', function (req, res) {

  // Check if the user is logged on.  If they are not then it will
  // initiate the oauth flow.
  if (!req.cookies.groopy2) {
    res.end(JSON.stringify({"stat":"fail", "code":"999","message":"Not logged on"}));
    return;
  } else {
    // Refresh the cookie expiry.
    req.cookies.groopy2.maxAge = 28 * 24 * 3600000; // 4 weeks
  }

  res.redirect('/#/' + req.params.text);

});






module.exports = app;
