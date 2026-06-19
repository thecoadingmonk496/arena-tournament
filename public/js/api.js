(function () {
  'use strict';

  var API_BASE = '/api';

  function isFormData(value) {
    return typeof FormData !== 'undefined' && value instanceof FormData;
  }

  async function parseResponse(response) {
    var contentType = response.headers.get('content-type') || '';

    if (contentType.indexOf('application/json') !== -1) {
      return response.json();
    }

    return { success: response.ok, error: await response.text() };
  }

  async function getAuthToken(forceRefresh) {
    var user = firebase.auth().currentUser;
    if (!user) {
      throw new Error('Please login first.');
    }

    return user.getIdToken(Boolean(forceRefresh));
  }

  async function request(endpoint, options, retry) {
    var config = options || {};
    var headers = Object.assign({}, config.headers || {});

    if (config.auth !== false) {
      headers.Authorization = 'Bearer ' + await getAuthToken(false);
    }

    var fetchOptions = {
      method: config.method || 'GET',
      headers: headers,
    };

    if (config.body !== undefined && config.body !== null) {
      if (isFormData(config.body)) {
        fetchOptions.body = config.body;
      } else {
        fetchOptions.body = JSON.stringify(config.body);
        fetchOptions.headers['Content-Type'] = 'application/json';
      }
    }

    var response = await fetch(API_BASE + endpoint, fetchOptions);
    var data = await parseResponse(response);

    if (!response.ok) {
      if (response.status === 401 && retry !== false && config.auth !== false) {
        var currentUser = firebase.auth().currentUser;
        if (currentUser) {
          await currentUser.getIdToken(true);
          return request(endpoint, config, false);
        }
      }

      var error = new Error(data.error || data.message || 'Request failed with status ' + response.status + '.');
      error.status = response.status;
      error.data = data;
      error.redirect = data.redirect || '';
      error.errors = data.errors || {};
      throw error;
    }

    return data;
  }

  window.getAuthToken = getAuthToken;
  window.api = {
    request: request,
    get: function (endpoint) {
      return request(endpoint, { method: 'GET' });
    },
    post: function (endpoint, body) {
      return request(endpoint, { method: 'POST', body: body });
    },
    put: function (endpoint, body) {
      return request(endpoint, { method: 'PUT', body: body || {} });
    },
    delete: function (endpoint) {
      return request(endpoint, { method: 'DELETE' });
    },
    publicGet: function (endpoint) {
      return request(endpoint, { method: 'GET', auth: false });
    },
    publicPost: function (endpoint, body) {
      return request(endpoint, { method: 'POST', body: body || {}, auth: false });
    },
  };
})();
