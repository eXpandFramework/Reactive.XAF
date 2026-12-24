using System;
using System.IO;
using System.Net.NetworkInformation;
using System.Reactive;
using System.Reactive.Linq;
using System.Threading;
using DevExpress.ExpressApp;
using DevExpress.ExpressApp.AmbientContext;
using DevExpress.ExpressApp.Blazor;
using DevExpress.ExpressApp.Blazor.Editors;
using DevExpress.ExpressApp.Blazor.Services;
using DevExpress.ExpressApp.Model;
using Fasterflect;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using NUnit.Framework;
using Xpand.Extensions.AppDomainExtensions;
using Xpand.Extensions.Network;
using Xpand.Extensions.Numeric;
using Xpand.Extensions.Reactive.Conditional;
using Xpand.Extensions.Reactive.Transform;
using Xpand.Extensions.Threading;
using Xpand.Extensions.Windows;
using Xpand.TestsLib.Common;
using Xpand.XAF.Modules.Reactive.Services;

namespace Xpand.TestsLib.Blazor {
	
	public abstract class BlazorCommonTest : CommonTest {
		protected IHost WebHost;

		static BlazorCommonTest() {
			TestsLib.Common.Extensions.ApplicationType = typeof(TestBlazorApplication);
			Environment.SetEnvironmentVariable("ASPNETCORE_ENVIRONMENT", "Development");
			AppDomain.CurrentDomain.Await(async () => await TestTracing.Use());
		}

		protected IObservable<Unit> StartTest<TStartup>(Func<BlazorApplication, IObservable<Unit>> test, Func<BlazorApplication, IObservable<Unit>> beforeSetup = null,
			Action<IServiceCollection> configureServices = null, Action<IWebHostBuilder> configureWebHostBuilder = null,TimeSpan? timeOut=null) where TStartup : class
			=> StartTest<TStartup>("Admin", test,beforeSetup,configureServices,configureWebHostBuilder,timeOut);

		
		protected IObservable<Unit> StartTest<TStartup>(string user, Func<BlazorApplication, IObservable<Unit>> test,
			Func<BlazorApplication, IObservable<Unit>> beforeSetup = null, Action<IServiceCollection> configureServices = null, 
			Action<IWebHostBuilder> configureWebHostBuilder = null,TimeSpan? timeOut=null)
			where TStartup : class
			=> Host.CreateDefaultBuilder().Observe()
				.Do(_ => TestContext.CurrentContext.Test.FullName.WriteSection())
				.Do(_ => Console.Out.WriteSection(TestContext.CurrentContext.Test.FullName))
				.StartTest<TStartup>($"http://localhost:{IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().GetRandomAvailablePort()}",
					TestBlazorAppPath(), user, test,beforeSetup,configureServices,configureWebHostBuilder,
					Environment.GetEnvironmentVariable("XAFTESTBrowser"), WindowPosition.FullScreen, LogContext.None,WindowPosition.BottomRight)
				.Timeout(timeOut??120.Seconds());

		public static int Port { get; set; } = 5000;

		private static string TestBlazorAppPath() {
			var dir = new DirectoryInfo(AppContext.BaseDirectory);
			while (dir is { Parent: not null }) {
				var candidate = Path.Combine(dir.FullName, "src", "Tests", "TestApplication.Blazor.Server");
				if (Directory.Exists(candidate)) {
					return candidate;
				}
				var sCandidate = Path.Combine(dir.FullName, "s", "src", "Tests", "TestApplication.Blazor.Server");
				if (Directory.Exists(sCandidate)) {
					return sCandidate;
				}
				dir = dir.Parent;
			}
			var currentCandidate = Path.Combine(Directory.GetCurrentDirectory(), "src", "Tests", "TestApplication.Blazor.Server");
			if (Directory.Exists(currentCandidate)) {
				return currentCandidate;
			}
			return Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, 
				@"..\..\..\..\..\src\Tests\TestApplication.Blazor.Server"));
		}

		public override void Dispose() {
			base.Dispose();
			CleanBlazorEnvironment();
		}

		protected void CleanBlazorEnvironment() {
			this.Await(() => WebHost?.StopAsync());
			WebHost?.Dispose();
			ClearValueManagerContext();
		}

		private static void ClearValueManagerContext() {
			var storageHolder = typeof(ValueManagerContext).Field("storageHolder", Flags.StaticPrivate)
				?? throw new InvalidOperationException($"{nameof(ValueManagerContext)} has no storageHolder field anymore.");
			var asyncLocal = storageHolder.GetValue(null)
				?? throw new InvalidOperationException($"{nameof(ValueManagerContext)}.storageHolder held no async local.");
			var value = asyncLocal.GetType().GetProperty("Value")
				?? throw new InvalidOperationException($"{nameof(ValueManagerContext)}.storageHolder is not an async local with a Value property.");
			value.SetValue(asyncLocal, null);
		}

		protected BlazorApplication NewBlazorApplication(Type startupType) {
			var defaultBuilder = Host.CreateDefaultBuilder();
			WebHost = defaultBuilder
				.ConfigureWebHostDefaults(webBuilder => {
					webBuilder.UseStartup(context => Activator.CreateInstance(startupType, context.Configuration)!);
					webBuilder.ConfigureKestrel(options => options.ListenAnyIP(0));
				})
				.Build();
			WebHost.Start();
			var containerInitializer = WebHost.Services.GetRequiredService<IValueManagerStorageContainerInitializer>();
			containerInitializer.Initialize();
			var serviceScope = WebHost.Services.CreateScope();
			var newBlazorApplication = serviceScope.ServiceProvider.GetService<IXafApplicationProvider>()?.GetApplication();

			newBlazorApplication.WhenApplicationModulesManager().TakeFirst()
				.SelectMany(manager => manager.WhenGeneratingModelNodes<IModelViews>().TakeFirst()
					.SelectMany().OfType<IModelListView>().Where(view => view.EditorType == typeof(DxGridListEditor))
					.Do(view => view.DataAccessMode = CollectionSourceDataAccessMode.Client))
				.Subscribe();
			return newBlazorApplication;
		}
	}
}